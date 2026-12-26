import { describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { IncrementalTranslation } from "../src/incremental-translation";
import { analyze, parseInsight } from "../src/translation";
import type { GlossMode, SentenceRef } from "../src/types";

const target = (text = "The pressure solution controls creep.") => buildDocument({ content: [{ content: [{ text }] }] }, "incremental").sentences[0];
const wire = (sentence: SentenceRef) => ({ ...sentence, tokens: sentence.tokens.map((token, index) => ({ ...token, id: `w${index}` })) });
const frame = (content: unknown, snapshot = false) => `data: ${JSON.stringify({ choices: [{ [snapshot ? "message" : "delta"]: { content } }] })}\n\n`;
const stream = (frames: string[]) => new Response(frames.join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
const config = { key: "test", model: "incremental", baseUrl: "https://incremental.example.test/v1" };
const visibleReply = '{"translation":"visible","glosses":[{"tokenIds":["w2"],"meaning":"visible gloss"}]}';
const hiddenReply = '{"translation":"hidden","glosses":[{"tokenIds":["w1"],"meaning":"hidden gloss"}]}';
const response = (content: string, streaming: boolean) => streaming
  ? stream(Array.from(content, char => frame(char)))
  : new Response(JSON.stringify({ choices: [{ message: { content } }] }));

describe("incremental translation scanner", () => {
  it("matches final parsing at every split, including escaped quotes, Unicode escapes and nested ignored fields", () => {
    const sentence = wire(target());
    const content = '<think>{"translation":"hidden"}</think>\n```json\n{"meta":{"translation":"ignore","a":[{"x":"}"}]},"translation":"译文 \\u4e0e \\"引号\\" \\\\ 路径","glosses":[{"tokenIds":["w1"],"meaning":"保留 , } 文本","extra":{"a":[1,2,],},},{"tokenIds":["w4"],"meaning":"蠕变"},],}\n```';
    const expected = parseInsight(content, sentence);
    for (let split = 0; split <= content.length; split++) {
      const parser = new IncrementalTranslation(sentence, "word");
      parser.append(content.slice(0, split)); parser.append(content.slice(split));
      expect(parser.current, `split ${split}`).toEqual(expected);
      expect(parser.work.scannedCharacters).toBe(content.length);
      expect(parser.work.parsedGlosses).toBe(2);
    }
  });

  it("keeps an unclosed translation private and emits only accepted completed values", () => {
    const parser = new IncrementalTranslation(wire(target()), "word");
    expect(parser.append('{"translation":"unfinished\\')).toBeUndefined();
    expect(parser.append('" quote')).toBeUndefined();
    expect(parser.append('","glosses":[')).toMatchObject({ translation: 'unfinished" quote', glosses: [] });
    expect(parser.append('{"tokenIds":["w1"],"meaning":"part')).toBeUndefined();
    expect(parser.append('ial"}')).toMatchObject({ glosses: [{ tokenIds: ["w1"], meaning: "partial" }] });
    expect(parser.append(',{"tokenIds":["w1"],"meaning":"duplicate"}')).toBeUndefined();
    expect(parser.append(',{"tokenIds":["invented"],"meaning":"illegal"}')).toBeUndefined();
    expect(parser.append(']}\n```\n')).toBeUndefined();
    expect(parser.work.parsedGlosses).toBe(3);
  });

  it.each(["word", "phrase"] as GlossMode[])("filters %s IDs once, ignores nested lookalikes and supports glossary-first output", mode => {
    const sentence = wire(target());
    const entries = [
      { tokenIds: ["w1", "w2"], meaning: "压溶作用" },
      { tokenIds: ["w4", "w3"], meaning: "reversed" },
      { tokenIds: ["w0", "w4"], meaning: "gapped" },
      { tokenIds: sentence.tokens.map(token => token.id), meaning: "whole sentence" },
      { tokenIds: ["invented"], meaning: "illegal" },
      { tokenIds: ["w1", "w1"], meaning: "duplicate" },
      { tokenIds: ["w0"], meaning: "该", extra: { tokenIds: ["w3"], meaning: "nested" } },
      null
    ];
    const content = JSON.stringify({ glosses: entries, translation: "该压溶作用控制蠕变。" });
    const parser = new IncrementalTranslation(sentence, mode);
    for (const c of content) parser.append(c);
    expect(parser.current).toEqual(parseInsight(content, sentence, mode));
    expect(parser.work.parsedGlosses).toBe(entries.length - 1);
  });

  it("invalidates an ambiguous second result rather than retaining the first translation", () => {
    const parser = new IncrementalTranslation(wire(target()), "word");
    parser.append('{"translation":"first"}');
    expect(parser.append('{"translation":"second"}')).toBeUndefined();
    expect(parser.ambiguous).toBe(true); expect(parser.current).toBeUndefined();
  });

  it("skips fragmented thinking tags with long attributes containing braces", () => {
    const parser = new IncrementalTranslation(wire(target()), "word");
    const content = '<THINK data="{' + "attribute".repeat(100) + '}">{"translation":"hidden"}</THINK>```json\n{"translation":"visible"}';
    for (const c of content) parser.append(c);
    expect(parser.current?.translation).toBe("visible");
    expect(parser.work.parsedStrings).toBe(2);
  });

  it("replaces partial state even with an empty or incomplete snapshot", () => {
    const parser = new IncrementalTranslation(wire(target()), "word");
    parser.append('{"translation":"old","glosses":[{"tokenIds":["w1"],"meaning":"old"}');
    expect(parser.replace("")).toBeUndefined(); expect(parser.current).toBeUndefined();
    expect(parser.replace('{"translation":"new')).toBeUndefined(); expect(parser.current).toBeUndefined();
    parser.append('","glosses":[{"tokenIds":["w1"],"meaning":"new"}]}');
    expect(parser.current?.glosses).toEqual([{ tokenIds: ["w1"], meaning: "new" }]);
  });

  it("scans a long one-character stream once and parses each completed gloss once", () => {
    const sentence = wire(target(Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ") + "."));
    const entries = sentence.tokens.map(token => ({ tokenIds: [token.id], meaning: "short meaning" }));
    const content = JSON.stringify({ translation: "完整译文。", metadata: "ignored content ".repeat(4000), glosses: entries });
    const parser = new IncrementalTranslation(sentence, "word");
    let changes = 0;
    for (let i = 0; i < content.length; i++) if (parser.append(content[i])) changes++;
    expect(parser.current).toEqual(parseInsight(content, sentence));
    expect(changes).toBe(entries.length + 1);
    expect(parser.work).toEqual({ scannedCharacters: content.length, parsedGlosses: entries.length, parsedStrings: 4 });
  });
});

describe("streaming translation integration", () => {
  it("suppresses repeated snapshots and whitespace while restoring canonical IDs from content arrays", async () => {
    const sentence = target(), progress = vi.fn();
    const content = '{"translation":"译文","glosses":[';
    const fetcher = vi.fn(async () => stream([
      frame([{ type: "text", text: content }, { type: "reasoning", text: "ignore" }]),
      frame(content, true), frame(" "), frame("\n"),
      frame('{"tokenIds":["w1"],"meaning":"岩石"}'),
      frame(content + '{"tokenIds":["w1"],"meaning":"岩石"}', true), frame("]}")
    ]));
    const result = await analyze(sentence, config, new AbortController().signal, fetcher, 1, progress);
    expect(result.glosses).toEqual([{ tokenIds: [sentence.tokens[1].id], meaning: "岩石" }]);
    expect(progress).toHaveBeenCalledTimes(2);
  });

  it("does not return a completed stale translation after a replacement snapshot fails", async () => {
    const fetcher = vi.fn(async () => stream([frame('{"translation":"stale","glosses":['), frame('{"translation":"new', true)]));
    await expect(analyze(target(), config, new AbortController().signal, fetcher, 1)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("resets the scanner for a retry and keeps the translation isolated from following context", async () => {
    const sentence = target("The rock deforms. Later context continues.");
    const progress = vi.fn();
    const fetcher = vi.fn(async () => stream(fetcher.mock.calls.length === 1
      ? [frame('{"translation":"岩石变形。后面的上下文继续追加很多文字。","glosses":[{"tokenIds":["w1"],"meaning":"old"}]}')]
      : [frame('{"translation":"岩石变形。","glosses":['), frame('{"tokenIds":["w1"],"meaning":"new"}]}')]));
    const result = await analyze(sentence, config, new AbortController().signal, fetcher, 2, progress);
    expect(result.translation).toBe("岩石变形。"); expect(result.glosses[0].meaning).toBe("new");
    expect(progress.mock.calls.every(([value]) => !value.translation.includes("上下文"))).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("shows the shortest candidate during the final retry, including a damaged glossary tail", async () => {
    const sentence = target("The rock deforms. Later context continues."), progress = vi.fn();
    const shorter = "岩石变形。后面的上下文继续追加。";
    const fetcher = vi.fn(async () => stream(fetcher.mock.calls.length === 1
      ? [frame(JSON.stringify({ translation: shorter, glosses: [] }))]
      : [frame('{"translation":"岩石变形。后面的上下文继续追加更多更多文字。","glosses":['), frame('{"meaning":"broken')]));
    const result = await analyze(sentence, config, new AbortController().signal, fetcher, 2, progress);
    expect(result.translation).toBe(shorter);
    expect(progress.mock.calls.every(([value]) => value.translation === shorter)).toBe(true);
  });

  it("keeps disabled glosses empty in progress and final results even when a provider ignores the request", async () => {
    const progress = vi.fn();
    const fetcher = vi.fn(async () => stream([frame('{"translation":"译文","glosses":['), frame('{"tokenIds":["w1"],"meaning":"unwanted"}]}')]));
    const result = await analyze(target(), config, new AbortController().signal, fetcher, 1, progress, false);
    expect(result.glosses).toEqual([]); expect(progress).toHaveBeenCalledTimes(1);
    expect(progress.mock.calls[0][0].glosses).toEqual([]);
  });

  it("never reveals translations inside an unfinished reasoning block", async () => {
    const progress = vi.fn();
    const fetcher = vi.fn(async () => stream([frame('<think>{"translation":"hidden"}') ]));
    await expect(analyze(target(), config, new AbortController().signal, fetcher, 1, progress)).rejects.toThrow();
    expect(progress).not.toHaveBeenCalled();
  });

  it("rejects multiple streamed translation objects without salvaging a previously completed object", async () => {
    const fetcher = vi.fn(async () => stream([frame('{"translation":"first"}'), frame('{"translation":"second"}')]));
    await expect(analyze(target(), config, new AbortController().signal, fetcher, 1)).rejects.toThrow();
  });
});

describe("thinking boundaries shared by incremental and final parsing", () => {
  const wrappers = [
    ["prose", "Here is my answer: "],
    ["fence", "```json\n"],
    ["prose and fence", "Here is my answer:\n```json\n"],
    ["leading", ""]
  ];
  it.each(wrappers)("ignores closed repeated thinking after %s in all parsing paths", async (_label, prefix) => {
    const content = prefix + `<think>${hiddenReply}</think><THINK data="x">${hiddenReply}</THINK>` + visibleReply + "\n```";
    const sentence = target(), parser = new IncrementalTranslation(wire(sentence), "word");
    const changes = [];
    for (const char of content) { const value = parser.append(char); if (value) changes.push(value); }
    const expected = { translation: "visible", glosses: [{ tokenIds: ["w2"], meaning: "visible gloss" }], contextTruncated: false };
    expect(parser.current).toEqual(expected); expect(parseInsight(content, wire(sentence))).toEqual(expected);
    expect(changes.every(value => value.translation === "visible")).toBe(true);
    for (const streaming of [true, false]) {
      const progress = vi.fn();
      const result = await analyze(sentence, config, new AbortController().signal, async () => response(content, streaming), 1, progress);
      expect(result).toEqual({ ...expected, glosses: [{ tokenIds: [sentence.tokens[2].id], meaning: "visible gloss" }] });
      expect(progress.mock.calls.every(([value]) => value.translation === "visible")).toBe(true);
    }
  });

  it.each(wrappers)("rejects unclosed thinking after %s in all parsing paths", async (_label, prefix) => {
    for (const previous of ["", `<think>${hiddenReply}</think>`]) {
      const content = prefix + previous + `<think>${hiddenReply}`;
      const parser = new IncrementalTranslation(wire(target()), "word");
      for (const char of content) expect(parser.append(char)).toBeUndefined();
      expect(parser.current).toBeUndefined(); expect(() => parseInsight(content, wire(target()))).toThrow();
      for (const streaming of [true, false]) {
        const progress = vi.fn();
        await expect(analyze(target(), config, new AbortController().signal, async () => response(content, streaming), 1, progress)).rejects.toThrow();
        expect(progress).not.toHaveBeenCalled();
      }
    }
  });

  it("retains a unique visible root before an unfinished thinking tail and keeps literal tags inside strings", async () => {
    const sentence = target();
    const visible = JSON.stringify({ translation: 'literal <think>{"translation":"literal"}</think>',
      glosses: [{ tokenIds: ["w2"], meaning: "literal <think> tag </think>" }] });
    const content = visible + `\nHere is more: <think>${hiddenReply}`;
    const parser = new IncrementalTranslation(wire(sentence), "word");
    for (const char of content) parser.append(char);
    const expected = parseInsight(visible, wire(sentence));
    expect(parser.current).toEqual(expected); expect(parseInsight(content, wire(sentence))).toEqual(expected);
    for (const streaming of [true, false]) {
      const result = await analyze(sentence, config, new AbortController().signal, async () => response(content, streaming), 1);
      expect(result.translation).toBe(expected.translation);
      expect(result.glosses[0].meaning).toBe(expected.glosses[0].meaning);
    }
  });
});

describe("root object isolation", () => {
  const unrelated = (translation?: unknown) => JSON.stringify({ ...(translation === undefined ? {} : { translation }),
    glosses: [{ tokenIds: ["w2"], meaning: "unrelated" }] });
  const glossFirst = '{"glosses":[{"tokenIds":["w2"],"meaning":"visible gloss"}],"translation":"visible"}';
  const damaged = '{"translation":"visible","glosses":[{"meaning":"broken';
  const cases = [
    ["glossary-only root before valid root", unrelated() + visibleReply, true],
    ["glossary-only root after valid root", visibleReply + unrelated(), true],
    ["glossary-only root before damaged candidate", unrelated() + damaged, false],
    ["null translation before valid root", unrelated(null) + visibleReply, true],
    ["null translation after valid root", visibleReply + unrelated(null), true],
    ["null translation tail after valid root", visibleReply + unrelated(null).slice(0, -1), true],
    ["empty translation before valid root", unrelated("") + visibleReply, true],
    ["empty translation after valid root", visibleReply + unrelated(""), true],
    ["empty translation tail after valid root", visibleReply + unrelated("").slice(0, -1), true],
    ["null translation before glossary-first candidate", unrelated(null) + glossFirst, true],
    ["empty translation after glossary-first candidate", glossFirst + unrelated(""), true]
  ] as const;
  it.each(cases)("isolates %s in progress, final and salvage", async (_label, content, hasGloss) => {
    const sentence = target(), parser = new IncrementalTranslation(wire(sentence), "word"), changes = [];
    for (const char of content) { const value = parser.append(char); if (value) changes.push(value); }
    const expected = { translation: "visible", glosses: hasGloss ? [{ tokenIds: ["w2"], meaning: "visible gloss" }] : [], contextTruncated: false };
    expect(parser.current).toEqual(expected); expect(parser.ambiguous).toBe(false);
    expect(changes.every(value => value.glosses.every(gloss => gloss.meaning === "visible gloss"))).toBe(true);
    if (hasGloss) expect(parseInsight(content, wire(sentence))).toEqual(expected);
    for (const streaming of [true, false]) {
      const progress = vi.fn();
      const result = await analyze(sentence, config, new AbortController().signal, async () => response(content, streaming), 1, progress);
      expect(result).toEqual({ ...expected, glosses: hasGloss ? [{ tokenIds: [sentence.tokens[2].id], meaning: "visible gloss" }] : [] });
      expect(progress.mock.calls.every(([value]) => value.glosses.every((gloss: { meaning: string }) => gloss.meaning === "visible gloss"))).toBe(true);
    }
  });

  it("still rejects two translated roots despite unrelated roots and thinking between them", async () => {
    const content = unrelated("") + visibleReply + `<think>${hiddenReply}</think>` + unrelated(null) + visibleReply;
    const parser = new IncrementalTranslation(wire(target()), "word");
    for (const char of content) parser.append(char);
    expect(parser.ambiguous).toBe(true); expect(parser.current).toBeUndefined();
    expect(() => parseInsight(content, wire(target()))).toThrow();
    for (const streaming of [true, false]) {
      await expect(analyze(target(), config, new AbortController().signal, async () => response(content, streaming), 1)).rejects.toThrow();
    }
  });

  it("resets thinking, roots and candidate ambiguity when a snapshot replaces the stream", async () => {
    const progress = vi.fn(), sentence = target();
    const fetcher = async () => stream([
      frame(unrelated() + visibleReply + visibleReply),
      frame(`Here is my answer: <think>${hiddenReply}`, true),
      frame(unrelated("") + glossFirst, true)
    ]);
    const result = await analyze(sentence, config, new AbortController().signal, fetcher, 1, progress);
    expect(result.glosses).toEqual([{ tokenIds: [sentence.tokens[2].id], meaning: "visible gloss" }]);
    expect(progress).toHaveBeenCalledTimes(1);
  });

  it("retries an unfinished thinking response with fresh root state", async () => {
    const sentence = target(), progress = vi.fn();
    const fetcher = vi.fn(async () => response(fetcher.mock.calls.length === 1
      ? `Here is my answer: <think>${hiddenReply}` : unrelated(null) + glossFirst, true));
    const result = await analyze(sentence, config, new AbortController().signal, fetcher, 2, progress);
    expect(result.translation).toBe("visible"); expect(result.glosses[0].meaning).toBe("visible gloss");
    expect(progress).toHaveBeenCalledTimes(1); expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects cancellation after a valid candidate while scanning an unrelated root", async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const controller = new AbortController(), progress = vi.fn();
    const input = new ReadableStream<Uint8Array>({ start(value) { body = value; } });
    const result = analyze(target(), config, controller.signal,
      async () => new Response(input, { headers: { "Content-Type": "text/event-stream" } }), 1, progress);
    body.enqueue(new TextEncoder().encode(frame(visibleReply + unrelated(null).slice(0, -1))));
    for (let i = 0; i < 60; i++) await Promise.resolve();
    expect(progress).toHaveBeenCalledTimes(1); controller.abort();
    await expect(result).rejects.toThrow("cancelled");
  });
});

describe("compact wire glosses", () => {
  it.each(["word", "phrase"] as const)("accepts only valid %s entries across stream boundaries", mode => {
    const input = wire(target());
    const content = JSON.stringify({ translation: "译文", glosses: [
      ["w0", "该"], ["w0", "duplicate"], [["w1", "w3"], "gap"], [["w2", "w1"], "reversed"],
      ["w1", "invalid", "extra"], ["w2", {}], ["fake", "unknown"], [["w1", "w2"], "压溶作用"],
      { tokenIds: ["w3"], meaning: "控\"制" }, ["w4", "蠕变"]
    ] });
    const expected = [{ tokenIds: ["w0"], meaning: "该" },
      ...(mode === "phrase" ? [{ tokenIds: ["w1", "w2"], meaning: "压溶作用" }] : []),
      { tokenIds: ["w3"], meaning: "控\"制" }, { tokenIds: ["w4"], meaning: "蠕变" }];
    const reader = new IncrementalTranslation(input, mode);
    for (const char of content) reader.append(char);
    expect(reader.current?.glosses).toEqual(expected);
    expect(parseInsight(content, input, mode).glosses).toEqual(expected);
    expect(reader.work.parsedGlosses).toBe(JSON.parse(content).glosses.length);
  });
  it("requires unambiguous IDs when a gateway serializes the compact pair as an object", () => {
    const input = wire(target());
    const content = JSON.stringify({ translation: "译文", glosses: [
      { id: "w7", meaning: "unknown" }, { id: "w0", tokenId: "w1", meaning: "conflict" },
      { id: "w0", tokenIds: null, meaning: "invalid override" }, { id: 0, meaning: "numeric" },
      { id: "w0", meaning: "这" }, { token: "w1", meaning: "压力" }, { token_id: "w2", meaning: "溶解" },
      { tokenId: "w3", meaning: "控制" }, { id: "w3", meaning: "duplicate" }, { word: "w4", meaning: "guess" }
    ] });
    const expected = ["这", "压力", "溶解", "控制"].map((meaning, i) => ({ tokenIds: ["w" + i], meaning }));
    const parser = new IncrementalTranslation(input, "word");
    for (const c of content) parser.append(c);
    expect(parser.current?.glosses).toEqual(expected);
    expect(parseInsight(content, input, "word").glosses).toEqual(expected);
  });
  it("maps short IDs back to real tokens on each progress event and at completion", async () => {
    const s = target(), progress = vi.fn();
    const content = JSON.stringify({ translation: "實驗", glosses: [["w0", "這"], ["w4", "蠕變"]] });
    const result = await analyze(s, config, new AbortController().signal, async () => response(content, true), 1, progress);
    expect(result.glosses).toEqual([{ tokenIds: [s.tokens[0].id], meaning: "这" }, { tokenIds: [s.tokens[4].id], meaning: "蠕变" }]);
    expect(progress.mock.calls[0][0].glosses).toEqual([]);
    expect(progress.mock.calls[1][0].glosses).toEqual(result.glosses.slice(0, 1));
    expect(progress.mock.calls.at(-1)![0]).toEqual(result);
  });
});

describe("ID-keyed contextual meanings", () => {
  it("publishes complete entries as they arrive, including escaped strings and repeated words", () => {
    const input = wire(target("The pressure on the plate."));
    const parser = new IncrementalTranslation(input, "word");
    const prefix = '{"translation":"板上的压力。","glosses":{"w0":"该","w1":"压';
    expect(parser.append(prefix)?.glosses).toEqual([{ tokenIds: ["w0"], meaning: "该" }]);
    const rest = '力","w3":"这块","unknown":"x","w2":{"w2":"on"},"w4":"板"}}';
    for (const char of rest) parser.append(char);
    const expected = [["w0", "该"], ["w1", "压力"], ["w3", "这块"], ["w4", "板"]].map(([id, meaning]) => ({ tokenIds: [id], meaning }));
    expect(parser.current?.glosses).toEqual(expected);
    expect(parseInsight(prefix + rest, input).glosses).toEqual(expected);
    expect(parser.work.scannedCharacters).toBe((prefix + rest).length);
  });
  it("accepts alternate explicit IDs without treating echoed source tokens as definitions", () => {
    const input = wire(target());
    const content = JSON.stringify({ translation: "译文", glosses: [
      { w0: "wrong", meaning: "错" }, { w0: "The", meaning: "该" }, { id: "w1", text: "pressure" },
      { id: "w1", text: "压力" }, { w2: "溶解", w3: "控制" }, { w4: "wrong", w9: "unknown" },
      { id: "w4", text: "冲突", token: "w3" }, { id: "w5", text: "越界" }, { w1: "重复" }
    ] });
    const expected = ["该", "压力", "溶解", "控制"].map((meaning, i) => ({ tokenIds: ["w" + i], meaning }));
    const parser = new IncrementalTranslation(input, "word");
    for (const c of content) parser.append(c);
    expect(parser.current?.glosses).toEqual(expected);
    expect(parseInsight(content, input).glosses).toEqual(expected);
  });
  it("remaps IDs on the first visible update and ignores a damaged tail without a second call", async () => {
    const s = target(), progress = vi.fn();
    const content = '{"translation":"實驗","glosses":{"w0":"這","w4":"蠕變","w1":"半';
    const fetcher = vi.fn(async () => response(content, true));
    const result = await analyze(s, config, new AbortController().signal, fetcher, 2, progress);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(result.glosses).toEqual([{ tokenIds: [s.tokens[0].id], meaning: "这" }, { tokenIds: [s.tokens[4].id], meaning: "蠕变" }]);
    expect(progress.mock.calls[0][0].glosses).toEqual([]);
    expect(progress.mock.calls.at(-1)![0]).toEqual(result);
  });
});
