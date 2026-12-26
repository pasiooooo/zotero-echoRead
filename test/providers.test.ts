import { describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { fragmentSentence } from "../src/selection-model";
import { alignTimings, listVoices, parseFishStream, synthesize } from "../src/fish";
import { analyze, contextualWindow, continuesPastTarget, parseInsight, targetContext } from "../src/translation";
import { withRetry, HttpError } from "../src/http";

const sentence = (text = "The rock and the rock.") => buildDocument({ content: [{ content: [{ text }] }] }, "doc").sentences[0];
const sse = (events: unknown[]) => events.map(x => `data: ${JSON.stringify(x)}\r\n\r\n`).join("");

describe("configurable word and phrase meanings", () => {
  it("defaults to one source token per meaning and accepts a contiguous phrase only when enabled", () => {
    const target = sentence("The pressure solution controls creep.");
    const phrase = { tokenIds: target.tokens.slice(1, 3).map(token => token.id), meaning: "压溶作用" };
    const word = { tokenIds: [target.tokens[0].id], meaning: "该" };
    const content = JSON.stringify({ translation: "该压溶作用控制蠕变。", glosses: [phrase, word] });
    expect(parseInsight(content, target).glosses).toEqual([word]);
    expect(parseInsight(content, target, "phrase").glosses).toEqual([phrase, word]);
  });
  it.each(["gapped", "reversed", "duplicate", "whole sentence"])("rejects a %s meaning even with phrase mode enabled", shape => {
    const target = sentence("The pressure solution controls creep."), ids = target.tokens.map(token => token.id);
    const invalid = shape === "gapped" ? [ids[1], ids[3]] : shape === "reversed" ? [ids[2], ids[1]]
      : shape === "duplicate" ? [ids[1], ids[1]] : ids;
    const word = { tokenIds: [ids[4]], meaning: "蠕变" };
    const result = parseInsight(JSON.stringify({ translation: "该压溶作用控制蠕变。", glosses: [{ tokenIds: invalid, meaning: "无效" }, word] }), target, "phrase");
    expect(result.glosses).toEqual([word]);
  });
  it.each(["single", "stream"])("preserves phrase mode, target language and source IDs through %s requests and repairs", async kind => {
    const target = sentence("The pressure solution controls creep."), progress = vi.fn();
    const reply = { translation: "圧力溶解がクリープを制御する。", glosses: [{ tokenIds: ["w1", "w2"], meaning: "圧力溶解" }] };
    let requests = 0;
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)), payload = JSON.parse(request.messages[1].content);
      expect(payload).toMatchObject({ glossMode: "phrase", targetLanguage: "ja" });
      const content = ++requests === 1 ? "invalid" : JSON.stringify(reply);
      return kind === "stream" ? new Response(sse([{ choices: [{ delta: { content } }] }]) + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } })
        : new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    });
    const config = { key: "test", model: "phrase-meanings", baseUrl: "https://example.test/v1", glossMode: "phrase" as const, targetLanguage: "ja" };
    const result = await analyze(target, config, new AbortController().signal, fetcher, 2, kind === "stream" ? progress : undefined);
    expect(result.glosses).toEqual([{ tokenIds: target.tokens.slice(1, 3).map(token => token.id), meaning: "圧力溶解" }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    if (kind === "stream") expect(progress).toHaveBeenCalledWith(expect.objectContaining({ glosses: result.glosses }));
  });
});

describe("configured translation language", () => {
  it("keeps legacy configurations translating sentence and word meanings into Simplified Chinese", async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      expect(JSON.parse(request.messages[1].content).targetLanguage).toBe("zh");
      expect(request.messages[0].content).toContain("Simplified Chinese");
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"translation":"岩石发生形变。","glosses":[]}' } }] }));
    });
    expect((await analyze(sentence("The rock deforms."), { key: "test", model: "legacy-target", baseUrl: "https://example.test/v1" },
      new AbortController().signal, fetcher)).translation).toBe("岩石发生形变。");
  });

  it.each(["en", "ja", "zh-Hant"])("uses %s for both sentence and word meanings without assuming an English source", async targetLanguage => {
    const target = sentence("Der Fels verformt sich.");
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)), payload = JSON.parse(request.messages[1].content);
      expect(payload.targetLanguage).toBe(targetLanguage); expect(payload.target).toBe(target.text);
      expect(request.messages[0].content).toContain(JSON.stringify(targetLanguage));
      expect(request.messages[0].content).not.toContain("Simplified Chinese");
      expect(request.messages[0].content).not.toContain("an English research paper");
      expect(request.messages[0].content).toMatch(/word meanings.*target language/i);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"translation":"Translated sentence","glosses":[{"tokenIds":["w1"],"meaning":"contextual meaning"}]}' } }] }));
    });
    const result = await analyze(target, { key: "test", model: "configured-target", baseUrl: "https://example.test/v1", targetLanguage }, new AbortController().signal, fetcher);
    expect(result.glosses[0].tokenIds).toEqual([target.tokens[1].id]);
  });

  it("preserves the selected language during corrective single-sentence retries", async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      expect(JSON.parse(request.messages[1].content).targetLanguage).toBe("en");
      expect(request.messages[0].content).toContain('"en"');
      const content = fetcher.mock.calls.length === 1 ? "invalid" : '{"translation":"The rock deforms.","glosses":[]}';
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    });
    expect((await analyze(sentence(), { key: "test", model: "retry-target", baseUrl: "https://example.test/v1", targetLanguage: "en" },
      new AbortController().signal, fetcher)).translation).toBe("The rock deforms.");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("uses the configured language for streamed sentence and glossary output", async () => {
    const progress = vi.fn();
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      expect(request.stream).toBe(true); expect(JSON.parse(request.messages[1].content).targetLanguage).toBe("en");
      expect(request.messages[0].content).toContain('"en"');
      return new Response(sse([
        { choices: [{ delta: { content: '{"translation":"Rock deforms.","glosses":[' } }] },
        { choices: [{ delta: { content: '{"tokenIds":["w1"],"meaning":"rock in this experiment"}]}' } }] }
      ]) + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    });
    const result = await analyze(sentence(), { key: "test", model: "stream-target", baseUrl: "https://example.test/v1", targetLanguage: "en" },
      new AbortController().signal, fetcher, 1, progress);
    expect(result.translation).toBe("Rock deforms."); expect(result.glosses[0].meaning).toBe("rock in this experiment");
    expect(progress).toHaveBeenCalledWith({ translation: "Rock deforms.", glosses: [], contextTruncated: false });
  });

});

describe("Fish timestamps are metadata snapshots, not packet deltas", () => {
  it("discovers named official and account voices, paginates and deduplicates IDs", async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer catalog-key");
      const query = new URL(url).searchParams;
      const own = query.get("self") === "true";
      const page = Number(query.get("page_number"));
      return new Response(JSON.stringify({ total: own ? 101 : 1, items: [{ _id: own && page === 2 ? "second" : "shared", title: own ? "My voice" : "Official voice", type: "tts", state: "trained" }, { _id: "not-speech", type: "asr" }] }));
    });
    const result = await listVoices("catalog-key", new AbortController().signal, fetcher);
    expect(result.voices).toEqual([{ id: "shared", name: "My voice", source: "own", languages: [] }, { id: "second", name: "My voice", source: "own", languages: [] }]);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.limited).toBe(false);
  });
  it("keeps available official voices if the account catalog is forbidden", async () => {
    const fetcher = vi.fn(async (url: string) => new URL(url).searchParams.has("self") ? new Response("", { status: 403 }) : new Response(JSON.stringify({ items: [{ _id: "voice", title: "Voice" }] })));
    const result = await listVoices("key", new AbortController().signal, fetcher);
    expect(result.voices[0].id).toBe("voice");
    expect(result.limited).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("replaces repeated snapshots, retains null snapshots and empty-audio corrections", () => {
    const result = parseFishStream(sse([
      { audio_base64: "AQI=", chunk_seq: 0, chunk_audio_offset_sec: 2, alignment: { segments: [{ text: "The", start: 0, end: 0.1 }] } },
      { audio_base64: "Aw==", chunk_seq: 0, chunk_audio_offset_sec: 2, alignment: null },
      { audio_base64: "", chunk_seq: 0, chunk_audio_offset_sec: 2, alignment: { segments: [{ text: "The rock", start: 0, end: 1 }] } }
    ]));
    expect([...result.audio]).toEqual([1, 2, 3]);
    expect(result.segments).toEqual([{ text: "The rock", start: 2, end: 3 }]);
  });
  it("aligns repeated words sequentially and never fabricates internal phrase timings", () => {
    const s = sentence();
    const timings = alignTimings(s, [
      { text: "The rock", start: 0, end: 1 },
      { text: "and", start: 1, end: 1.2 },
      { text: "the", start: 1.2, end: 1.4 },
      { text: "rock.", start: 1.4, end: 1.8 }
    ]);
    expect(timings[0].tokenIds).toEqual(s.tokens.slice(0, 2).map(t => t.id));
    expect(timings.at(-1)!.tokenIds).toEqual([s.tokens.at(-1)!.id]);
    expect(timings).toHaveLength(4);
    expect(alignTimings(s, [{ text: "unknown words", start: 0, end: 1 }])).toEqual([]);
  });
  it("can return sentence-only audio and fixes the MP3 format without changing models", async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body))).toMatchObject({ format: "mp3", text: "The rock and the rock." });
      expect(new Headers(init.headers).get("model")).toBe("explicit-model");
      return new Response(sse([{ audio_base64: "AQI=", chunk_seq: 0, alignment: null }]));
    });
    const clip = await synthesize(sentence(), { key: "test-key", model: "explicit-model", referenceId: "" }, new AbortController().signal, fetcher);
    expect(clip.timings).toEqual([]);
    expect(clip.audio).toBeInstanceOf(Blob);
  });
  it("rejects terminal stream errors even after some audio arrived", () => {
    const prefix = sse([{ audio_base64: "AQI=", chunk_seq: 0, alignment: null }]);
    expect(() => parseFishStream(prefix + 'event: error\ndata: {"message":"failed"}\n\n')).toThrow();
    expect(() => parseFishStream(prefix + sse([{ event: "finish", reason: "error" }]))).toThrow();
  });
});

describe("translation limited to the target sentence", () => {
  const paragraph = "Mountain gardens have the lowest temperatures. Trees shade the soil. Their roots hold water.";
  const sentences = buildDocument({ content: [{ content: [{ text: paragraph }] }] }, "overrun").sentences;
  const reply = (translation: string, glosses = "[]") => `{"translation":${JSON.stringify(translation)},"glosses":${glosses}}`;
  const json = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  const config = { key: "test", model: "overrun", baseUrl: "https://example.test/v1" };
  it("sends the neighboring text separately from the target", () => {
    expect(targetContext(sentences[1])).toEqual({ before: sentences[0].text, after: sentences[2].text, truncated: false });
    expect(targetContext(sentences[0]).before).toBe("");
  });
  it("detects a translation that continues into the following sentences", () => {
    expect(continuesPastTarget("山地花园温度最低。树木为土壤遮阴。树根储存水分。", sentences[0], targetContext(sentences[0]).after)).toBe(true);
    expect(continuesPastTarget("山地花园的温度最低。", sentences[0], targetContext(sentences[0]).after)).toBe(false);
    expect(continuesPastTarget("Mountain gardens have the lowest temperatures. Trees shade the soil.", sentences[0], "Trees shade the soil.")).toBe(true);
    expect(continuesPastTarget("树木为土壤遮阴。树根储存水分。", sentences[2], "")).toBe(false);
    const abbreviated = sentence("Rocks deform, e.g. by creep, at depth.");
    expect(continuesPastTarget("Les roches se déforment, p. ex. par fluage, en profondeur.", abbreviated, "More text.")).toBe(false);
  });
  it("keeps a completed translation when only the glossary JSON is malformed instead of asking again", async () => {
    const target = sentences[0];
    const broken = '{"translation":"山地花园的温度最低。","glosses":[{"tokenIds":["w0"],"meaning":"山地"}},{"tokenIds":["w1"],"meaning":"花园"}}]}';
    const fetcher = vi.fn(async () => json(broken));
    const result = await analyze(target, config, new AbortController().signal, fetcher);
    expect(result.translation).toBe("山地花园的温度最低。"); expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.glosses[0]).toEqual({ tokenIds: [target.tokens[0].id], meaning: "山地" });
  });
  it("retries a translation that ran into the following sentences and never shows it", async () => {
    const progress = vi.fn(), requests: any[] = [];
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)); requests.push(body);
      const content = requests.length === 1 ? reply("山地花园温度最低。树木为土壤遮阴。树根储存水分。") : reply("山地花园的温度最低。");
      return new Response(sse([{ choices: [{ delta: { content } }] }]) + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    });
    const result = await analyze(sentences[0], config, new AbortController().signal, fetcher, 2, progress);
    expect(result.translation).toBe("山地花园的温度最低。");
    expect(requests[1].messages.at(-1).content).toMatch(/continued into the text after the target/);
    expect(progress.mock.calls.every(([value]) => !value.translation.includes("树木"))).toBe(true);
  });
  it.each(["pressure", "intuition"])("does not publish an entire paragraph for the word %s, even at the end of context", async word => {
    const parent = sentence("We investigate " + word), start = parent.text.indexOf(word);
    const target = fragmentSentence({ sentence: parent, start, end: start + word.length });
    const progress = vi.fn(), payloads: any[] = [], meaning = word === "pressure" ? "压力" : "直觉";
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      payloads.push(JSON.parse(JSON.parse(String(init.body)).messages[1].content));
      const content = reply(payloads.length === 1 ? "我们首先测量了水箱中的初始水位。接下来研究管内压力如何变化。" : meaning);
      return new Response(sse([{ choices: [{ delta: { content } }] }]), { headers: { "Content-Type": "text/event-stream" } });
    });
    const result = await analyze(target, config, new AbortController().signal, fetcher, 2, progress, false);
    expect(payloads).toMatchObject([{ target: word, before: "We investigate" }, { target: word, before: "", after: "" }]);
    expect(result.translation).toBe(meaning);
    expect(progress.mock.calls.map(([value]) => value.translation)).toEqual([meaning]);
  });
  it("uses an exact token meaning instead of a paragraph, but rejects repeated overruns without a usable gloss", async () => {
    const target = fragmentSentence({ sentence: sentence("Under pressure the samples deform."), start: 6, end: 14 });
    const paragraph = "由外部施加的压力引起的形变".repeat(7);
    const withGloss = vi.fn(async () => json(reply(paragraph, '[{"tokenIds":["w0"],"meaning":"压力"}]')));
    expect((await analyze(target, config, new AbortController().signal, withGloss)).translation).toBe("压力");
    expect(withGloss).toHaveBeenCalledOnce();
    const failure = vi.fn(async () => json(reply(paragraph))), progress = vi.fn();
    await expect(analyze(target, config, new AbortController().signal, failure, 2, progress)).rejects.toThrow(/词义/);
    expect(failure).toHaveBeenCalledTimes(2); expect(progress).not.toHaveBeenCalled();
  });
  it("keeps the shorter candidate when a split translation is repeated, rather than failing", async () => {
    const fetcher = vi.fn(async () => json(fetcher.mock.calls.length === 1 ? reply("山地花园温度最低。树木为土壤遮阴。树根储存水分。") : reply("这是山地花园。气温最低。")));
    expect((await analyze(sentences[0], config, new AbortController().signal, fetcher)).translation).toBe("这是山地花园。气温最低。");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("accepts a multi-sentence translation of the last sentence in a paragraph", async () => {
    const fetcher = vi.fn(async () => json(reply("其分布仍然不清楚。这一点很重要。")));
    expect((await analyze(sentences[2], config, new AbortController().signal, fetcher)).translation).toBe("其分布仍然不清楚。这一点很重要。");
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("paragraph-context insight", () => {
  it("caps accidentally merged paragraph context at 2000 characters while retaining the complete target", async () => {
    const s = sentence("The target result is significant.");
    s.paragraphText = "Earlier context. ".repeat(600) + s.text + " Later context.".repeat(600);
    s.paragraphStart = s.paragraphText.indexOf(s.text);
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      const payload = JSON.parse(request.messages[1].content);
      expect(payload.before.length + payload.target.length + payload.after.length).toBeLessThanOrEqual(2000);
      expect(payload.target).toBe(s.text); expect(payload.paragraph).toBeUndefined();
      expect(payload.after).not.toContain(s.text); expect(payload.after.startsWith("Later context.")).toBe(true);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"translation":"目标结果显著。","glosses":[]}' } }] }));
    });
    await analyze(s, { key: "test", model: "test", baseUrl: "https://example.test/v1" }, new AbortController().signal, fetcher);
  });
  it("publishes a complete streamed translation before the glossary response finishes", async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({ start(controller) { body = controller; } });
    const fetcher = vi.fn(async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } }));
    const progress = vi.fn();
    const result = analyze(sentence(), { key: "test", model: "test", baseUrl: "https://example.test/v1" }, new AbortController().signal, fetcher, 1, progress);
    body.enqueue(encoder.encode(sse([{ choices: [{ delta: { content: '{"translation":"岩石与岩石。","glosses":[' } }] }])));
    try {
      for (let i = 0; i < 60; i++) await Promise.resolve();
      expect(progress).toHaveBeenCalledWith({ translation: "岩石与岩石。", glosses: [], contextTruncated: false });
    } finally {
      body.enqueue(encoder.encode(sse([{ choices: [{ delta: { content: '{"tokenIds":["w1"],"meaning":"岩石"}]}' } }] }]) + "data: [DONE]\n\n"));
      body.close();
      await result.catch(() => {});
    }
    expect((await result).glosses[0].tokenIds).toEqual([sentence().tokens[1].id]);
  });
  it("handles fragmented UTF-8 and SSE frames without showing an unfinished translated string", async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder(), progress = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ start(controller) { body = controller; } });
    const result = analyze(sentence(), { key: "test", model: "fragments", baseUrl: "https://example.test/v1" }, new AbortController().signal,
      async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } }), 1, progress);
    const first = encoder.encode(sse([{ choices: [{ delta: { content: '{"translation":"岩石\\"与' } }] }]));
    for (let i = 0; i < first.length; i++) body.enqueue(first.slice(i, i + 1));
    for (let i = 0; i < 180; i++) await Promise.resolve();
    expect(progress).not.toHaveBeenCalled();
    const rest = encoder.encode(sse([{ choices: [{ delta: { content: '岩石。","glosses":[]}' } }] }]) + "data: [DONE]\r\n\r\n");
    for (let i = 0; i < rest.length; i++) body.enqueue(rest.slice(i, i + 1));
    body.close();
    expect((await result).translation).toBe('岩石"与岩石。');
    expect(progress).toHaveBeenCalled();
  });
  it("keeps an already completed translation when only the glossary tail is truncated, without charging for a repeat", async () => {
    const fetcher = vi.fn(async () => new Response(sse([
      { choices: [{ delta: { content: '{"translation":"完整译文。","glosses":[{"tokenIds":["w1"],"meaning":"岩石"},' } }] },
      { choices: [{ delta: { content: '{"tokenIds":["w2"],"meaning":"' }, finish_reason: "length" }] }
    ]) + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }));
    const result = await analyze(sentence(), { key: "test", model: "tail", baseUrl: "https://example.test/v1" }, new AbortController().signal, fetcher);
    expect(result.translation).toBe("完整译文。"); expect(result.glosses[0].meaning).toBe("岩石"); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("falls back once only when a compatible service explicitly rejects streaming", async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => JSON.parse(String(init.body)).stream
      ? new Response('{"error":"stream is not supported"}', { status: 400 })
      : new Response(JSON.stringify({ choices: [{ message: { content: '{"translation":"兼容译文。","glosses":[]}' } }] })));
    const config = { key: "test", model: "no-stream-test", baseUrl: "https://compat.example.test/v1" };
    expect((await analyze(sentence(), config, new AbortController().signal, fetcher)).translation).toBe("兼容译文。");
    expect(fetcher).toHaveBeenCalledTimes(2);
    await analyze(sentence(), config, new AbortController().signal, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetcher.mock.calls[2][1].body)).stream).toBe(false);
  });
  it("does not retry an unauthorized streaming request", async () => {
    const fetcher = vi.fn(async () => new Response("Unauthorized", { status: 401 }));
    await expect(analyze(sentence(), { key: "test", model: "denied", baseUrl: "https://example.test/v1" }, new AbortController().signal, fetcher)).rejects.toMatchObject({ status: 401 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("cancels a stalled stream after a translation arrived without returning it to a stopped session", async () => {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder(), cancelledBody = vi.fn(), controller = new AbortController(), progress = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ start(value) { body = value; }, cancel: cancelledBody });
    const result = analyze(sentence(), { key: "test", model: "cancel", baseUrl: "https://example.test/v1" }, controller.signal,
      async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } }), 1, progress);
    body.enqueue(encoder.encode(sse([{ choices: [{ delta: { content: '{"translation":"已完成译文。","glosses":[' } }] }])));
    for (let i = 0; i < 60; i++) await Promise.resolve();
    expect(progress).toHaveBeenCalledTimes(1); controller.abort();
    await expect(result).rejects.toThrow("cancelled"); expect(cancelledBody).toHaveBeenCalledTimes(1);
  });
  it("does not guess between multiple different translation objects", () => {
    expect(() => parseInsight('{"translation":"example"}\n{"translation":"actual"}', sentence())).toThrow();
  });
  it("does not strip literal think tags from a valid translated string", () => {
    expect(parseInsight('{"translation":"标签 <think> 并非推理 </think>","glosses":[]}', sentence()).translation).toBe("标签 <think> 并非推理 </think>");
  });
  it("accepts explanatory text around fenced JSON without changing quoted text", () => {
    expect(parseInsight('Here is the result:\n```json\n{"translation":"保留 , } 原文", "glosses":[],}\n```\nDone.', sentence()).translation).toBe("保留 , } 原文");
  });
  it("ignores a reasoning block and parses only the actual answer", () => {
    expect(parseInsight('<think>{"translation":"不要显示推理"}</think>\n{"translation":"正确译文","glosses":[]}', sentence()).translation).toBe("正确译文");
  });
  it("handles text content parts and uses compact wire IDs mapped to real token IDs", async () => {
    const s = sentence();
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const payload = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
      expect(payload.tokens[0].id).toBe("w0");
      return new Response(JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: '{"translation":"译文","glosses":[{"tokenIds":["w1"],"meaning":"岩石"}]}' }] } }] }));
    });
    const result = await analyze(s, { baseUrl: "https://translator.example/v1", key: "key", model: "custom" }, new AbortController().signal, fetcher);
    expect(result.glosses[0].tokenIds).toEqual([s.tokens[1].id]);
  });
  it("uses a corrective retry and a larger output budget after truncation", async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body));
      if (fetcher.mock.calls.length === 1) return new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: '{"translation":"半句' } }] }));
      expect(request.messages.at(-1).content).toContain("complete JSON");
      expect(request.max_tokens).toBeGreaterThanOrEqual(2048);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"translation":"完整译文","glosses":[]}' } }] }));
    });
    expect((await analyze(sentence(), { baseUrl: "https://translator.example/v1", key: "key", model: "custom" }, new AbortController().signal, fetcher)).translation).toBe("完整译文");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("validates identities and keeps a valid translation when glossary entries are missing or illegal", () => {
    const s = sentence();
    const result = parseInsight(JSON.stringify({ translation: "岩石与岩石。", glosses: [
      { tokenIds: [s.tokens[1].id], meaning: "岩石" },
      { tokenIds: ["invented"], meaning: "wrong" }
    ] }), s);
    expect(result.translation).toBe("岩石与岩石。");
    expect(result.glosses).toHaveLength(1);
    expect(() => parseInsight('{"translation":""}', s)).toThrow();
  });
  it("keeps the target in long context rather than truncating the paragraph head", () => {
    const text = "Earlier context. ".repeat(50) + "Target sentence. " + "Later context. ".repeat(50);
    const model = buildDocument({ content: [{ content: [{ text }] }] }, "doc");
    const s = model.sentences.find(x => x.text === "Target sentence.")!;
    const window = contextualWindow(s, 100);
    expect(window.text).toContain("Target sentence.");
    expect(window.truncated).toBe(true);
  });
  it("uses a compatible chat endpoint and sends context plus stable tokens", async () => {
    const s = sentence();
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://translator.example/v1/chat/completions");
      const body = JSON.parse(String(init.body));
      expect(body.response_format).toBeUndefined();
      expect(JSON.parse(body.messages[1].content).tokens).toEqual(s.tokens.map((token, index) => ({ id: `w${index}`, text: token.text })));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"translation":"译文","glosses":[]}' } }] }));
    });
    expect((await analyze(s, { baseUrl: "https://translator.example/v1/", key: "key", model: "custom" }, new AbortController().signal, fetcher)).translation).toBe("译文");
  });
});

describe("bounded retries and cancellation", () => {
  it("never retries unauthorized requests", async () => {
    const fn = vi.fn(async () => { throw new HttpError(401); });
    await expect(withRetry(fn, new AbortController().signal, { delayMs: 0 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("retries transient failures only once", async () => {
    const fn = vi.fn(async () => { throw new HttpError(429); });
    await expect(withRetry(fn, new AbortController().signal, { delayMs: 0 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(2);
  });
  it("can cancel during retry backoff", async () => {
    const controller = new AbortController();
    const fn = vi.fn(async () => { controller.abort(); throw new HttpError(503); });
    await expect(withRetry(fn, controller.signal)).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
