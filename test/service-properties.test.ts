// SPDX-License-Identifier: AGPL-3.0-only
import { it, expect, vi } from "vitest";
import { fc, cases } from "./properties";
import { buildDocument } from "../src/document";
import { alignTimings, listVoices, parseFishStream } from "../src/fish";
import { withRetry } from "../src/http";
import { IncrementalTranslation } from "../src/incremental-translation";
import { analyzeSelection } from "../src/selection-analysis";
import { translateSelection } from "../src/selection-translation";
import { analyze, parseInsight } from "../src/translation";
import { defaultConfig, languageCode, normalizeExcludedLanguages, normalizeSpeechExcludedLanguages,
  selectionSpeechEnabledForText, translationTargetLanguage } from "../src/profiles";
import { createProviders } from "../src/providers";


const config = { baseUrl: "https://example.test/v1", model: "test", key: "test" };
const signal = () => new AbortController().signal;
const sentence = (text: string) => buildDocument({ content: [{ content: [{ text }] }] }, "doc").sentences[0];
const response = (content: unknown, finish_reason = "stop") =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason }] }));
const n = fc.integer({ min: 1, max: 24 });
const sse = (packets: unknown[]) => packets.map(p => "data: " + JSON.stringify(p) + "\r\n\r\n").join("");

it("0.3.0/1 0.2.1/1 case-buffering / case-reader-lifecycle / case-word-timing — revisions retain offsets, merge measured fragments and skip mismatched words", () => {
  fc.assert(fc.property(fc.nat(10), fc.nat(100), fc.integer({ min: 1, max: 6 }), fc.boolean(), (seq, offset, cut, omit) => {
    const chunk = omit ? {} : { chunk_seq: seq };
    const source = sentence("Reading 42 matters.");
    const segments = ["Reading".slice(0, cut), "Reading".slice(cut), "forty-two", "matters"].map((text, i) => ({ text, start: i, end: i + 1 }));
    const result = parseFishStream(sse([
      { ...chunk, audio_base64: "AQI=", chunk_audio_offset_sec: offset, alignment: { segments: [segments[0]] } },
      { ...chunk, alignment: { segments } }, { ...chunk, alignment: { segments: [] } }
    ]));
    expect([...result.audio]).toEqual([1, 2]);
    expect(alignTimings(source, result.segments)).toEqual([
      { tokenIds: [source.tokens[0].id], start: offset, end: offset + 2 },
      { tokenIds: [source.tokens[2].id], start: offset + 3, end: offset + 4 }
    ]);
  }), cases());
});

it("0.1.1/6 case-buffering / case-early-translation / case-streaming — chunking preserves a completed translation before the glossary and the final JSON", () => {
  fc.assert(fc.property(fc.string({ maxLength: 40 }), n, fc.boolean(), (literal, size, fenced) => {
    const s = sentence("The rock moves."), scanner = new IncrementalTranslation(s, "word");
    const first = (fenced ? "~~~json\n" : "") + '<think>{"translation":"hidden"}</think>{"translation":' + JSON.stringify("译" + literal + "🙂");
    const rest = ',"glosses":[' + s.tokens.map(t => JSON.stringify({ tokenIds: [t.id], meaning: 'a,}"\\' })).join(",") + ",],}";
    const feed = (part: string) => { for (let i = 0; i < part.length; i += size) scanner.append(part.slice(i, i + size)); };
    feed(first);
    expect(scanner.current).toMatchObject({ translation: "译" + literal + "🙂", glosses: [] });
    feed(rest);
    expect(scanner.current).toEqual(parseInsight(first + rest, s));
    expect(scanner.current!.glosses).toHaveLength(s.tokens.length);
    expect(scanner.work.scannedCharacters).toBe(first.length + rest.length);
  }), cases());
});

it("1.4.1/1 1.4.1/2 case-target-sentence — overrun is withheld and corrected, broken glossary tails keep a valid target at no extra cost", async () => {
  await fc.assert(fc.asyncProperty(n, fc.boolean(), async (repeat, overrun) => {
    const s = sentence("Target moves. Additional data follow."), seen: string[] = [], bodies: any[] = [];
    const result = await analyze(s, config, signal(), async (_, init) => {
      bodies.push(JSON.parse(String(init.body)));
      const first = overrun && bodies.length === 1;
      const content = '{"translation":"' + (first ? "移动。后文的数据在这里" + "重".repeat(repeat) : "移动。") + '","glosses":[';
      return new Response(sse([{ choices: [{ delta: { content } }] }]), { headers: { "content-type": "text/event-stream" } });
    }, 2, value => seen.push(value.translation));
    expect(JSON.parse(bodies[0].messages[1].content)).toMatchObject({ target: s.text, after: "Additional data follow." });
    expect(bodies).toHaveLength(overrun ? 2 : 1);
    if (overrun) expect(bodies[1].messages.at(-1).content).toContain("continued");
    expect(result.translation).toBe("移动。");
    expect(seen).toEqual(["移动。"]);
  }), cases(16));
});

it("1.3.0/4 1.3.1/6 case-paragraph-priority / case-pronunciation — whole selection is the sole translation target, surrounding context stays local", async () => {
  await fc.assert(fc.asyncProperty(n, fc.string(), async (count, suffix) => {
    const text = "First selected. ".repeat(count) + "Last selected.";
    const actual = await translateSelection({ text, context: "PRIVATE" + suffix }, config, signal(), async (_, init) => {
      const body = JSON.parse(String(init.body));
      expect(JSON.parse(body.messages[1].content)).toEqual({ target: text, targetLanguage: "zh" });
      expect(JSON.stringify(body)).not.toContain("PRIVATE");
      return response("整段译文");
    });
    expect(actual).toBe("整段译文");
  }), cases(16));
});

it("1.3.1/1 1.3.1/2 1.3.0/3 case-popup-layout / case-pronunciation — singleton and interval rows cover the text exactly, even with a length finish", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 90 }), fc.boolean(), async (count, broken) => {
    const text = Array.from({ length: count }, (_, i) => "word" + i).join(" ");
    let calls = 0;
    const result = await analyzeSelection({ text, kind: "sentence" }, config, signal(), async (_, init) => {
      const { units, target } = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
      if (!units) {
        expect(broken && calls === 1).toBe(true);
        calls++;
        expect(JSON.parse(String(init.body)).messages[0].content).toContain("改用原文片段");
        return response(JSON.stringify(target.split(" ").map((text: string) => ({ text, role: "主语", meaning: "义" }))));
      }
      const rows = units.map(([index]: [number]) => index % 2 ? [index, index, "谓语", "义"] : [index, "主语", "义"]);
      if (++calls === 1 && broken) rows.splice(Math.floor(rows.length / 2), 1);
      return response(JSON.stringify(rows), broken && calls === 1 ? "stop" : "length");
    });
    expect(result.blocks.map(b => b.text).join(" ")).toBe(text);
    expect(calls).toBe(Math.ceil(count / 64) + Number(broken));
  }), cases(24));
});

it("case-request-limits — only timed speech requests glosses in a translation-only selection session", async () => {
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom("fish" as const, "index" as const, "openai-speech" as const, "openai-realtime" as const), n,
      async (protocol, words) => {
        const draft = defaultConfig();
        draft.speechProfiles[0].protocol = protocol;
        Object.assign(draft.translationProfiles[0], config);
        const fetcher = vi.fn(async (_: string, init: RequestInit) => {
          const target = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
          expect(target.tokens?.length).toBe(protocol === "fish" ? words : undefined);
          return response('{"translation":"译"}');
        });
        vi.stubGlobal("fetch", fetcher);
        await createProviders(draft, { language: "en", translationOnly: true }).insight(sentence("word ".repeat(words)), signal());
        expect(fetcher).toHaveBeenCalledOnce();
      }), cases(20));
  } finally { vi.unstubAllGlobals(); }
});

it("case-language-filter — exclusion lists are canonical sets and empty pronunciation lists stay empty", () => {
  fc.assert(fc.property(fc.array(fc.constantFrom("en-US", "English", "中文", "zh_CN", "ja", "DE", " ")), values => {
    const speech = normalizeSpeechExcludedLanguages(values);
    expect(normalizeSpeechExcludedLanguages([...values].reverse().concat(values))).toEqual(speech);
    expect(normalizeExcludedLanguages(values)).toEqual(speech.length ? speech : ["zh"]);
    const cfg = defaultConfig(); cfg.selectionSpeechExcludedLanguages = values;
    expect(selectionSpeechEnabledForText(cfg, "岩石", "en")).toBe(!speech.includes("zh"));
  }), cases());
  for (const name of Object.getOwnPropertyNames(Object.prototype)) {
    expect(languageCode(name)).toBeUndefined();
    expect(() => translationTargetLanguage(name)).toThrow();
  }
});

it("1.5.0/2 late provider success after cancellation cannot escape a retry boundary", async () => {
  await fc.assert(fc.asyncProperty(n, async value => {
    const controller = new AbortController();
    const pending = withRetry(async () => { await Promise.resolve(); return value; }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow(/cancel/i);
  }), cases(10));
});

it("1.5.0/1 1.3.1/2 reconstructs only complete, unambiguous source partitions across compatible JSON shapes", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 2, maxLength: 10 }),
    fc.boolean(), fc.boolean(), fc.boolean(), async (sizes, quote, object, structured) => {
      const words = Array.from({ length: sizes.reduce((a, b) => a + b) }, (_, i) => "rock" + (i % 3));
      const text = words.join(" "), index = (i: number) => quote ? String(i) : i;
      let next = 0;
      const expected: string[] = [];
      const blocks = sizes.map(size => {
        const start = index(next), end = index(next + size - 1);
        expected.push(words.slice(next, next += size).join(" "));
        return object ? size === 1 ? { index: start, role: "subject", meaning: "义" } : { start, end, role: "verb", meaning: "义" }
          : size === 1 ? [start, "主语", "义"] : [[start, end], "谓语", "义"];
      });
      let calls = 0;
      const result = await analyzeSelection({ kind: "sentence", text, sentences: [text] }, config, signal(), async () => {
        calls++;
        return response(structured ? { blocks } : JSON.stringify({ blocks }));
      });
      expect(result.blocks.map(b => b.text)).toEqual(expected);
      expect(calls).toBe(1);
    }), cases());
});

it("never disguises a gap, wrong number or second answer as a source-verified repair", async () => {
  await fc.assert(fc.asyncProperty(n, fc.boolean(), async (number, overlap) => {
    const text = "Strain was " + number + ".";
    let calls = 0;
    const pending = analyzeSelection({ kind: "sentence", text }, config, signal(), async () => {
      calls++;
      return response(JSON.stringify(calls === 1 ? [["0", "1", "主语", "应变"], [overlap ? "1" : "3", "3", "谓语", "数值"]]
        : [{ text: "Strain was " + (number + 1) + ".", role: "主句", meaning: "错误数值" }]));
    });
    await expect(pending).rejects.toThrow(/不属于原文/);
    expect(calls).toBe(2);
  }), cases(15));
});

it("the 64-unit boundary cannot leave a trailing period in a batch by itself", async () => {
  for (const count of [64, 128, 192]) {
    const text = "term ".repeat(count).trim() + ".";
    const result = await analyzeSelection({ kind: "sentence", text }, { ...config, model: "gpt-4o" }, signal(), async (_, init) => {
      const { messages } = JSON.parse(String(init.body)), { units, target } = JSON.parse(messages[1].content);
      expect(messages[0].content).toContain("一个完整JSON对象");
      expect(target).toContain("term");
      return response(JSON.stringify({ blocks: [[0, units.length - 1, "主语", "义"]] }));
    });
    expect(result.blocks.map(b => b.text).join(" ")).toBe(text);
  }
});

it("1.5.0/1 rejects an isolated whole-sentence gloss or conflicting coordinates and retries against the exact source", async () => {
  await fc.assert(fc.asyncProperty(n, fc.boolean(), async (value, summary) => {
    const text = "Rocks move " + value + " m.";
    let calls = 0;
    const actual = await analyzeSelection({ kind: "sentence", text }, config, signal(), async (_, init) => {
      const body = JSON.parse(String(init.body)), prompt = JSON.parse(body.messages[1].content);
      if (++calls === 1) return response([{ text, ...(summary ? {} : { start: 1, end: 50 }),
        role: summary ? "完整句子" : "谓语", meaning: "无效" }]);
      expect(prompt).not.toHaveProperty("units");
      expect(prompt.target).toBe(text);
      return response([{ text: "Rocks", role: "subject" }, { text: text.slice(6), role: "verb" }]);
    });
    expect(actual.blocks.map(b => [b.role, b.text])).toEqual([["主语", "Rocks"], ["谓语", text.slice(6)]]);
    expect(calls).toBe(2);
  }), cases(12));
});

it("1.3.1/3 only an explicit trailing full-span summary may be discarded and it cannot hide missing grammar", async () => {
  await fc.assert(fc.asyncProperty(n, fc.constantFrom("blocks", "analysis", "result"), fc.boolean(),
    fc.constantFrom(".", "!", "?", "。"), async (count, key, gap, mark) => {
      const text = "Rock ".repeat(count) + "moves" + mark;
      const rows = [[0, count - 1, "主语", "岩石"], [count, "谓语", "移动"], [count + 1, "punctuation", null],
        [0, count + 1, "完整句子", "岩石移动。"]];
      if (gap) rows.splice(1, 1);
      let calls = 0;
      const pending = analyzeSelection({ kind: "sentence", text }, config, signal(), async () => {
        calls++;
        return response({ [key]: rows });
      });
      if (gap) await expect(pending).rejects.toThrow(/索引/);
      else expect((await pending).blocks.map(b => b.text)).toEqual([text.split(" moves")[0], "moves", mark]);
      expect(calls).toBe(gap ? 2 : 1);
    }), cases(24));
});

it("1.5.0/3 1.3.0/2 — negotiation preserves target, changes the JSON prompt and never cycles through rejected budgets", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom(400, 422), fc.boolean(), fc.boolean(), n, async (status, refuseBoth, reverse, count) => {
    const text = "Rock ".repeat(count) + "moves.", seen = new Set<string>();
    const pending = analyzeSelection({ kind: "sentence", text }, { ...config, model: "gpt-5" }, signal(), async (_, init) => {
      const body = JSON.parse(String(init.body)), request = JSON.parse(body.messages[1].content);
      expect(request.target).toBe(text);
      expect(body.messages[0].content).toContain(body.response_format ? "一个完整JSON对象" : "一个完整JSON数组");
      expect(seen.has(String(init.body))).toBe(false);
      seen.add(String(init.body));
      const rejected = [body.response_format && "response_format", "max_completion_tokens" in body ? "max_completion_tokens" : refuseBoth && "max_tokens"];
      const name = (reverse ? rejected.reverse() : rejected).find(Boolean);
      if (name) return new Response("unsupported " + name, { status });
      return response([[0, count - 1, "主语", "岩石"], [count, count + 1, "谓语", "移动"]]);
    });
    if (refuseBoth) await expect(pending).rejects.toThrow(String(status));
    else expect((await pending).blocks.map(block => block.text).join(" ")).toBe(text);
    expect(seen.size).toBeLessThanOrEqual(3);
  }), cases(20));
});

it("1.5.0/5 1.4.5/1 — nested reasoning never enters streamed, final, paragraph or structure results at any chunk size", async () => {
  await fc.assert(fc.asyncProperty(n, fc.boolean(), fc.boolean(), async (step, closed, repeat) => {
    const draft = '{"translation":"PRIVATE"}', answer = '{"translation":"译文 <think>"}';
    const tag = '<THINK mode="test">{<analysis>' + draft + '</analysis>' + draft + (closed ? '</think>' : "");
    const prefix = (repeat ? "<analysis>" + draft + "</analysis>" : "") + tag;
    const source = sentence("Rocks move."), stream = new IncrementalTranslation(source, "word");
    const text = prefix + answer;
    for (let i = 0; i < text.length; i += step) {
      expect(stream.append(text.slice(i, i + step))?.translation).not.toBe("PRIVATE");
    }
    const paragraph = translateSelection({ text: source.text }, config, signal(), async () => response(prefix + "译文"));
    const structure = analyzeSelection({ kind: "sentence", text: source.text }, config, signal(), async () =>
      response(prefix + '[[0,"主语","岩石"],[1,2,"谓语","移动"]]'));
    if (closed) {
      expect(stream.current?.translation).toBe("译文 <think>");
      expect(parseInsight(text, source)).toEqual(stream.current);
      await expect(paragraph).resolves.toBe("译文");
      expect((await structure).blocks.map(block => block.text)).toEqual(["Rocks", "move."]);
    } else {
      expect(stream.current).toBeUndefined();
      expect(() => parseInsight(text, source)).toThrow();
      await Promise.all([expect(paragraph).rejects.toThrow(), expect(structure).rejects.toThrow()]);
    }
  }), cases(20));
});

it("1.1.0/1 — only complete source tuples survive Unicode alignment, even through a text-part envelope", async () => {
  await fc.assert(fc.asyncProperty(n, fc.constantFrom("analysis", "result", "blocks", "segments"), fc.boolean(), fc.boolean(),
    async (number, key, mutate, useParts) => {
      const text = "The ﬁnite–element model " + number + " works.", blocks = [
        ["The finite-element model " + (number + Number(mutate)), "主語（Subject）", "模型"], ["works.", "verb", "有效"]
      ];
      let calls = 0;
      const answer = analyzeSelection({ kind: "sentence", text }, config, signal(), async () => {
        calls++;
        const object = { [key]: blocks, summary: "验证" };
        return response(useParts ? [{ type: "output_text", text: JSON.stringify(object) }] : object);
      });
      if (mutate) await expect(answer).rejects.toThrow();
      else expect((await answer).blocks.map(b => [b.role, b.text])).toEqual([["主语", text.slice(0, -7)], ["谓语", "works."]]);
      expect(calls).toBe(mutate ? 2 : 1);
    }), cases(30));
});

it("1.4.5/2 — a damaged glossary cannot import entries from another JSON root", () => {
  fc.assert(fc.property(n, fc.boolean(), fc.boolean(), (width, before, damaged) => {
    const s = sentence("Rock moves."), id = s.tokens[0].id;
    const entry = (meaning: string) => ({ meaning, tokenIds: [id] });
    const orphan = JSON.stringify({ glosses: [entry("other")] }), parser = new IncrementalTranslation(s, "word");
    const valid = JSON.stringify({ translation: "译", glosses: [entry("current")] });
    const text = (before ? orphan : "") + (damaged ? valid.slice(0, -2) + ',{"token' : valid + orphan);
    for (let i = 0; i < text.length; i += width) parser.append(text.slice(i, i + width));
    expect(parser.current?.glosses).toEqual([entry("current")]);
    if (!damaged) expect(parseInsight(text, s)).toEqual(parser.current);
  }), cases());
});

it("0.3.0/1 0.3.0/2 — exhausted character work produces no guessed times, overlaps stop at the next measured start", () => {
  fc.assert(fc.property(n, fc.integer({ min: 667000, max: 710000 }), (offset, size) => {
    const s = sentence("Rock moves.");
    const segments = [{ text: "Rock", start: offset, end: offset + 1 }, { text: "moves", start: offset + .8, end: offset + 2 }];
    const aligned = alignTimings(s, segments);
    expect(aligned).toEqual(segments.map(({ start, end }, i) => ({ tokenIds: [s.tokens[i].id], start, end: segments[i + 1]?.start ?? end })));
    expect(alignTimings(s, segments.map(segment => ({ ...segment, start: offset })))).toEqual([{
      tokenIds: s.tokens.map(token => token.id), start: offset, end: offset + 2
    }]);
    expect(alignTimings(s, [...segments, { text: "z".repeat(size), start: offset + 3, end: offset + 4 }])).toEqual([]);
  }), cases(12));
});

it("1.3.1/1 1.3.0/1 1.3.0/3 — truncated batches shrink and all retries share one HTTP ceiling", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 10 }), fc.boolean(), async (count, permanent) => {
    const sentences = Array.from({ length: count }, (_, i) => "Rock " + i + " moves.");
    const lengths: number[] = [];
    const pending = analyzeSelection({ kind: "paragraph", text: sentences.join(" "), sentences }, config, signal(), async (_, init) => {
      const { units, target } = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
      lengths.push(units.length);
      expect(units.length).toBeLessThanOrEqual(6);
      expect(units.map(([, text]: [number, string]) => text).join(" ")).toBe(target);
      if (permanent || units.length > 2) return response('[[0,"result"', "length");
      return response(units.map(([i]: [number]) => [i, "result", "结果"]), "length");
    });
    if (permanent) await expect(pending).rejects.toMatchObject({ responseExcerpt: expect.stringContaining("目标片段") });
    else {
      const actual = await pending;
      expect(actual.blocks.map(b => b.text)).toEqual(sentences);
      expect(actual.sentences?.map(s => s.text)).toEqual(sentences);
      if (count > 2) expect(Math.min(...lengths)).toBeLessThan(lengths[0]);
    }
    expect(lengths.length).toBeLessThanOrEqual(24);
  }), cases(16));
});

it("1.3.1/4 — the prompt covers its complete example and the failure reports the actual index range", async () => {
  await fc.assert(fc.asyncProperty(n, async count => {
    const text = "Rock ".repeat(count) + "moves.", messages: string[] = [];
    const pending = analyzeSelection({ kind: "sentence", text }, config, signal(), async (_, init) => {
      const body = JSON.parse(String(init.body));
      messages.push(body.messages[0].content);
      return response([[0, "主语", "岩石"]]);
    });
    await expect(pending).rejects.toMatchObject({
      responseExcerpt: expect.stringContaining("目标片段：" + (count + 2) + "（索引0至" + (count + 1) + "）")
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('[[0,"Rocks"],[1,"move"],[2,"."]]');
    expect(messages[0]).toContain('[[0,"主语","岩石"],[1,2,"谓语","移动"]]');
    expect(messages[0]).toContain("不附加");
    expect(messages[1]).toContain("改用原文片段");
  }), cases(16));
});

it("0.1.1/6 — short token IDs round-trip across content parts and an invalid first answer changes the retry", async () => {
  await fc.assert(fc.asyncProperty(n, n, async (length, width) => {
    const s = sentence("Rock ".repeat(length) + "moves."), bodies: any[] = [];
    const result = await analyze(s, config, signal(), async (_, init) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      const target = JSON.parse(body.messages[1].content);
      expect(target.tokens).toEqual(s.tokens.map((token, i) => ({ id: "w" + i, text: token.text })));
      if (bodies.length === 1) return response('{"translation":"broken', "length");
      const answer = 'JSON: {"translation":"译","glosses":[{"tokenIds":["w0"],"meaning":"义"},{"tokenIds":["w999"],"meaning":"猜测"},],}';
      return response(Array.from({ length: Math.ceil(answer.length / width) }, (_, i) =>
        ({ type: "text", text: answer.slice(i * width, (i + 1) * width) })));
    });
    expect(bodies).toHaveLength(2);
    expect(bodies[1].messages).toHaveLength(3);
    expect(bodies[1].messages[1]).toEqual(bodies[0].messages[1]);
    expect(result.glosses).toEqual([{ tokenIds: [s.tokens[0].id], meaning: "义" }]);
  }), cases(14));
});

it("1.5.0/1 — a bare row needs full coverage and competing answers cannot shadow one another", async () => {
  await fc.assert(fc.asyncProperty(n, fc.boolean(), fc.boolean(), async (count, structured, source) => {
    const text = Array(count).fill("rock").join(" ");
    const row = source ? { text, role: "主语", meaning: "岩石" } : [0, count - 1, "主语", "岩石"];
    const fetch = (value: unknown) => analyzeSelection({ kind: "sentence", text }, config, signal(), async () =>
      response(structured ? value : JSON.stringify(value)));
    expect((await fetch(row)).blocks).toEqual([{ text, role: "主语", meaning: "岩石" }]);
    expect((await fetch({ blocks: [row], analysis: "explanation" })).blocks[0].text).toBe(text);
    await expect(fetch({ blocks: [row], result: [[0, count - 1, "宾语", "错误"]] })).rejects.toThrow(/多个/);
    await expect(fetch([1, count - 1, "主语", "部分"])).rejects.toThrow();
  }), cases(12));
});

it("1.5.0/3 — whitespace normalization never joins separate numbers or splits a measurement", async () => {
  await fc.assert(fc.asyncProperty(n, n, fc.boolean(), async (a, b, join) => {
    const source = (separator: string) => "Compare " + a + separator + b + " values.";
    const call = (separator: string) => analyzeSelection({ kind: "sentence", text: source(join ? " " : "") },
      config, signal(), async () => response([{ text: source(separator), role: "谓语", meaning: "数值" }]));
    await expect(call(join ? "" : " ")).rejects.toThrow();
    expect((await call(join ? "\n" : "")).blocks[0].text).toBe(source(join ? " " : ""));
  }), cases(15));
});

it("0.1.1/3 — voice pages end at five per source, reject unavailable voices and prefer my matching voice", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 8 }), async (official, own) => {
    const calls = { official: 0, own: 0 };
    const { voices, limited } = await listVoices("test", signal(), async url => {
      const params = new URL(String(url)).searchParams, source = params.get("self") ? "own" : "official";
      const page = ++calls[source];
      expect(params.get("page_number")).toBe(String(page));
      const voice = { _id: "id" + page, type: "tts", state: "trained", title: " " + source + " " };
      return Response.json({ items: [voice, { _id: "wrong", type: "other" }, { _id: "taken", dmca_taken_down: true },
        { _id: "waiting", state: "training" }], has_more: page < (source === "own" ? own : official) });
    });
    expect(calls).toEqual({ own: Math.min(5, own), official: Math.min(5, official) });
    expect(limited).toBe(Math.max(own, official) > 5);
    expect(voices.map(v => [v.id, v.name, v.source])).toEqual(Array.from({ length: Math.max(calls.own, calls.official) }, (_, i) => {
      const source = i < own ? "own" : "official";
      return ["id" + (i + 1), source, source];
    }));
  }), cases(12));
});

it("1.5.0/5 — removing nested reasoning preserves both sides of the translated passage and literal comparisons", async () => {
  await fc.assert(fc.asyncProperty(n, n, fc.constantFrom("analysis", "think"), async (a, b, tag) => {
    const before = "起始段落 " + a + " < " + b + "\n", after = "结束段落 " + b + " > " + a;
    const draft = "<" + tag + "><think>SECRET</think>draft</" + tag + ">";
    expect(await translateSelection({ text: "The complete passage." }, config, signal(), async () =>
      response(before + draft + after + draft))).toBe(before + after);
  }), cases(18));
});

it("1.5.0/1 — source tuples cannot pass off mere punctuation or a translation as the only grammatical role", async () => {
  await fc.assert(fc.asyncProperty(n, fc.constantFrom("标点", "整句译文", "完整句子翻译", "Full sentence translation", "句子释义", "translation", "123"),
    async (i, role) => {
      const text = "Study " + i + ".";
      await expect(analyzeSelection({ kind: "sentence", text }, config, signal(), async () =>
        response([{ text, role, meaning: "没有语法结构" }]))).rejects.toThrow();
    }), cases(18));
});

it("1.5.0/2 — a provider ignoring abort cannot hang cancellation or keep an attempt open past its timeout", async () => {
  vi.useFakeTimers();
  try {
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.constantFrom(1 as const, 2 as const), n, async (abort, attempts, ms) => {
      const parent = new AbortController(), calls: AbortSignal[] = [];
      const finished = vi.fn();
      const request = withRetry(signal => {
        calls.push(signal);
        return new Promise<string>(() => { /* intentionally ignores signal */ });
      }, parent.signal, { timeoutMs: ms, delayMs: 0, attempts }).then(finished, finished);
      if (abort) parent.abort();
      await vi.advanceTimersByTimeAsync(2 * ms + 2);
      expect(finished).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
      expect(finished.mock.calls[0][0].message).toMatch(abort ? /cancel/i : /超时/);
      expect(calls).toHaveLength(abort ? 1 : attempts);
      expect(calls.every(signal => signal.aborted)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await request;
    }), cases(10));
  } finally { vi.useRealTimers(); }
});

it("1.3.0/3 — at the 24-batch limit every unit survives once, beyond it no doomed request is sent", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom("paragraph" as const, "sentence" as const),
    fc.integer({ min: -2, max: 8 }), async (kind, extra) => {
      const size = kind === "paragraph" ? 6 : 64, count = 24 * size + extra;
      const units = Array.from({ length: count }, (_, i) => kind === "sentence" ? "a" : "S" + i + ".");
      let calls = 0;
      const request = analyzeSelection({ kind, text: units.join(" "), sentences: kind === "paragraph" ? units : undefined },
        config, signal(), async (_, init) => {
          calls++;
          const { units } = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
          expect(units.length).toBeLessThanOrEqual(size);
          return response(units.map(([i]: [number]) => [i, "主语", "说明"]));
        });
      if (extra > 0) await expect(request).rejects.toThrow(/24次/);
      else expect((await request).blocks.map(b => b.text)).toEqual(units);
      expect(calls).toBe(extra > 0 ? 0 : 24);
    }), cases(12));
});

it("1.5.0/1 — nested envelopes preserve typed grammar rows and competing result fields stay ambiguous", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 3 }), n, async (depth, number) => {
    const text = "Rocks move " + number + ".";
    const rows = [{ type: "text", text: "Rocks", role: "subject" }, { type: "text", text: text.slice(6), role: "verb" }];
    let value: unknown = rows;
    for (let i = 0; i < depth; i++) value = { [i % 2 ? "result" : "data"]: value };
    const fetch = (content: unknown) => analyzeSelection({ kind: "sentence", text }, config, signal(), async () => response(content));
    for (const raw of [value, [{ role: "assistant", type: "text", text: JSON.stringify(value) }]]) {
      expect((await fetch(raw)).blocks.map(b => b.text)).toEqual(rows.map(row => row.text));
    }
    await expect(fetch({ result: value, blocks: [[0, 3, "主句", "另一个答案"]] })).rejects.toThrow(/多个/);
    await expect(fetch({ result: { result: { data: { data: { blocks: rows } } } } })).rejects.toThrow(/层级/);
  }), cases(14));
});
