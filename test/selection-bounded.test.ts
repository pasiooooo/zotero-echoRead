import { describe, expect, it, vi } from "vitest";
import { analyzeSelection } from "../src/selection-analysis";
import { translateSelection } from "../src/selection-translation";
import { SelectionService } from "../src/selection-service";
import { buildDocument } from "../src/document";
import { InvalidReply } from "../src/http";
import type { Fetcher } from "../src/types";

const config = { key: "test", model: "bounded-test", baseUrl: "https://example.test/v1" };
const signal = () => new AbortController().signal;
const reply = (content: unknown, finish_reason = "stop", usage?: unknown) => new Response(JSON.stringify({ choices: [{ finish_reason, message: { content } }], usage }));
const batchReply: Fetcher = async (_url, init) => {
  const target = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
  return reply(JSON.stringify(target.kind === "paragraph" ? target.units.map(([index]: [number, string]) => [index, "结果", "简短释义"])
    : [[0, target.units.length - 1, "主语", "简短释义"]]));
};

describe("bounded indexed analysis and selection scope", () => {
  it("keeps separately indexed ellipsis periods intact, including at an exhausted output budget", async () => {
    const text = "Rock... works.";
    const analysis = await analyzeSelection({ kind: "sentence", text, sentences: [text] }, config, signal(),
      async () => reply(JSON.stringify([[0, 0, "主语", "岩石"], [1, 1, "标点", ""], [2, 2, "标点", ""], [3, 3, "标点", ""], [4, 5, "谓语", "起作用"]]), "length"));
    expect(analysis.blocks.map(block => block.text)).toEqual(["Rock", ".", ".", ".", "works."]);
    expect(analysis.sentences?.[0].blocks).toEqual(analysis.blocks);
  });
  it("preserves unknown labels as strings instead of reading inherited alias properties", async () => {
    const analysis = await analyzeSelection({ kind: "sentence", text: "Rock works." }, config, signal(),
      async () => reply(JSON.stringify([[0, 2, "constructor", "标签"]])));
    expect(analysis.blocks[0].role).toBe("constructor");
  });
  it("reconstructs indexed text locally, including repeated words and original whitespace", async () => {
    const analysis = await analyzeSelection({ kind: "sentence", text: "The  rock, rock deforms." }, config, signal(),
      async () => reply(JSON.stringify([[0, 1, "主语", "岩石"], [2, 3, "同位语", "再次提及"], [4, 5, "谓语", "变形"]])));
    expect(analysis.blocks.map(block => block.text)).toEqual(["The  rock", ", rock", "deforms."]);
  });
  it.each([
    [[1, 3, "主语", "缺少开头"]], [[0, 1, "主语", "重复"], [1, 3, "谓语", "重叠"]],
    [[0, 4, "主语", "越界"]], [[0, 1, "主语", "缺少结尾"]], [[0.5, 3, "主语", "非整数"]]
  ].map(rows => ({ rows })))("rejects missing, overlapping or invalid indices: %j", async ({ rows }) => {
    const fetcher = vi.fn<Fetcher>(async () => reply(JSON.stringify(rows)));
    await expect(analyzeSelection({ kind: "sentence", text: "The rock deforms." }, config, signal(), fetcher)).rejects.toBeInstanceOf(InvalidReply);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("keeps different meanings on identical paragraph sentences by their index", async () => {
    const sentences = ["A model works.", "A model works."], text = sentences.join(" ");
    const analysis = await analyzeSelection({ kind: "paragraph", text, sentences }, config, signal(),
      async () => reply(JSON.stringify({ blocks: [[0, "背景", "首句"], [1, "结果", "次句"]] })));
    expect(analysis.sentences?.map(sentence => sentence.blocks[0].meaning)).toEqual(["首句", "次句"]);
    expect(analysis.blocks.map(block => block.text)).toEqual(sentences);
  });
  it("bounds long paragraphs to six sentences per request and joins complete results", async () => {
    const sentences = Array.from({ length: 14 }, (_, index) => `Sentence ${index + 1} is complete.`), fetcher = vi.fn(batchReply);
    const result = await analyzeSelection({ kind: "paragraph", text: sentences.join(" "), sentences, context: "OUTSIDE_SELECTION" }, config, signal(), fetcher);
    expect(result.blocks.map(block => block.text)).toEqual(sentences); expect(result.sentences).toHaveLength(14);
    expect(fetcher).toHaveBeenCalledTimes(3);
    for (const [, init] of fetcher.mock.calls) {
      const payload = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
      expect(payload.units.length).toBeLessThanOrEqual(6); expect(String(init.body)).not.toContain("OUTSIDE_SELECTION");
    }
  });
  it("joins a long sentence after bounded requests without losing its final punctuation", async () => {
    const text = Array.from({ length: 130 }, (_, index) => `word${index}`).join(" ") + ".", fetcher = vi.fn(batchReply);
    const result = await analyzeSelection({ kind: "sentence", text }, config, signal(), fetcher);
    expect(result.blocks.map(block => block.text).join(" ")).toBe(text);
    expect(fetcher.mock.calls.every(([, init]) => JSON.parse(JSON.parse(String(init.body)).messages[1].content).units.length <= 64)).toBe(true);
  });
  it("recovers from real truncated containers by reducing the number of sentences", async () => {
    const sentences = Array.from({ length: 6 }, (_, index) => `Sentence ${index} works.`);
    const fetcher = vi.fn<Fetcher>(async (url, init) => {
      const payload = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
      return payload.units.length > 2 ? reply('[[0,"背景","cut off', "length") : batchReply(url, init);
    });
    const result = await analyzeSelection({ kind: "paragraph", text: sentences.join(" "), sentences }, config, signal(), fetcher);
    expect(result.blocks.map(block => block.text)).toEqual(sentences);
    expect(fetcher.mock.calls.length).toBeGreaterThan(2); expect(fetcher.mock.calls.length).toBeLessThanOrEqual(24);
  });
  it("also reduces a batch when the gateway cuts off the outer Chat Completions JSON", async () => {
    const sentences = Array.from({ length: 6 }, (_, index) => `Sentence ${index} works.`);
    const fetcher = vi.fn<Fetcher>(async (url, init) => {
      const size = JSON.parse(JSON.parse(String(init.body)).messages[1].content).units.length;
      if (size <= 2) return batchReply(url, init);
      const response = await batchReply(url, init);
      return new Response((await response.text()).slice(0, -1));
    });
    const result = await analyzeSelection({ kind: "paragraph", text: sentences.join(" "), sentences }, config, signal(), fetcher);
    expect(result.blocks.map(block => block.text)).toEqual(sentences); expect(fetcher.mock.calls.length).toBeLessThanOrEqual(24);
  });
  it("never accepts a completed legacy container that omits selected source words", async () => {
    const fetcher = vi.fn<Fetcher>(async () => reply(JSON.stringify([{ text: "rock", role: "主语", meaning: "岩石" }])));
    await expect(analyzeSelection({ kind: "sentence", text: "The rock deforms." }, config, signal(), fetcher)).rejects.toThrow(/覆盖/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("counts all compatibility requests against the same 24-request operation budget", async () => {
    const sentences = Array.from({ length: 150 }, (_, index) => `S${index}.`);
    const fetcher = vi.fn<Fetcher>(async (url, init) => {
      const body = JSON.parse(String(init.body));
      if (body.thinking) return new Response('unsupported thinking', { status: 400 });
      if (body.max_tokens > 2048) return new Response('max_tokens maximum is 2048', { status: 400 });
      return batchReply(url, init);
    });
    await expect(analyzeSelection({ kind: "paragraph", text: sentences.join(" "), sentences }, { ...config, model: "deepseek-v4-flash" }, signal(), fetcher)).rejects.toThrow(/24次/);
    expect(fetcher).not.toHaveBeenCalled();
    // 144 normally fits exactly. Negotiation uses some of those same requests.
    const exact = sentences.slice(0, 144);
    await expect(analyzeSelection({ kind: "paragraph", text: exact.join(" "), sentences: exact },
      { ...config, model: "deepseek-v4-flash" }, signal(), fetcher)).rejects.toThrow(/24次/);
    expect(fetcher).toHaveBeenCalledTimes(24);
  });
  it("disables documented DeepSeek thinking and requests a compact JSON object", async () => {
    const fetcher = vi.fn(batchReply);
    await analyzeSelection({ kind: "sentence", text: "The rock deforms." }, { ...config, model: "deepseek/deepseek-v4-flash" }, signal(), fetcher);
    expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toMatchObject({ thinking: { type: "disabled" }, response_format: { type: "json_object" } });
  });
  it("uses OpenAI reasoning budgets while removing only an explicitly unsupported control", async () => {
    let calls = 0;
    const fetcher = vi.fn<Fetcher>(async (url, init) => ++calls === 1 ? new Response('unsupported response_format', { status: 400 }) : batchReply(url, init));
    await analyzeSelection({ kind: "sentence", text: "The rock deforms." }, { ...config, model: "gpt-6-test", baseUrl: "https://api.openai.com/v1" }, signal(), fetcher);
    const first = JSON.parse(String(fetcher.mock.calls[0][1].body)), second = JSON.parse(String(fetcher.mock.calls[1][1].body));
    expect(first.max_completion_tokens).toBeGreaterThanOrEqual(12_288); expect(first.max_tokens).toBeUndefined();
    expect(second.reasoning_effort).toBe("low"); expect(second.response_format).toBeUndefined(); expect(second.messages).toHaveLength(2);
  });
  it("negotiates a reported smaller output budget without altering the target", async () => {
    const fetcher = vi.fn<Fetcher>(async (url, init) => JSON.parse(String(init.body)).max_tokens > 2048
      ? new Response('max_tokens must be at most 2048', { status: 400 }) : batchReply(url, init));
    await analyzeSelection({ kind: "sentence", text: "The rock deforms." }, config, signal(), fetcher);
    expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init.body)).max_tokens)).toEqual([8192, 4096, 2048]);
    expect(fetcher.mock.calls.every(([, init]) => JSON.parse(JSON.parse(String(init.body)).messages[1].content).target === "The rock deforms.")).toBe(true);
  });
  it("uses documented reasoning token limits through a proxy and accepts its explicit legacy alias", async () => {
    const fetcher = vi.fn<Fetcher>(async (url, init) => "max_completion_tokens" in JSON.parse(String(init.body))
      ? new Response("Unknown max_completion_tokens parameter; use max_tokens", { status: 400 }) : batchReply(url, init));
    await analyzeSelection({ kind: "sentence", text: "Rock works." }, { ...config, model: "openai/gpt-6-test" }, signal(), fetcher);
    const first = JSON.parse(String(fetcher.mock.calls[0][1].body)), next = JSON.parse(String(fetcher.mock.calls[1][1].body));
    expect(first.max_completion_tokens).toBeGreaterThanOrEqual(12_288); expect(first.reasoning_effort).toBe("low");
    expect(next.max_tokens).toBe(first.max_completion_tokens); expect(next.max_completion_tokens).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("keeps unknown models free of proprietary controls and exposes bounded reasoning diagnostics", async () => {
    const fetcher = vi.fn<Fetcher>(async () => reply(null, "length", { completion_tokens: 8192, completion_tokens_details: { reasoning_tokens: 8192 } }));
    await expect(analyzeSelection({ kind: "sentence", text: "word" }, config, signal(), fetcher)).rejects.toMatchObject({
      analysisFailure: "token_limit", responseExcerpt: expect.stringContaining('"reasoning":8192')
    });
    const body = JSON.parse(String(fetcher.mock.calls[0][1].body));
    expect(body.thinking).toBeUndefined(); expect(body.reasoning_effort).toBeUndefined(); expect(body.response_format).toBeUndefined();
  });
  it("keeps translation target-only through an optional-parameter compatibility fallback", async () => {
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body)), target = JSON.parse(body.messages[1].content);
      if (body.thinking) return new Response('unsupported thinking', { status: 400 });
      return reply(target.context ? "WRONG_CONTEXT_TRANSLATION" : "ONLY_SELECTED_TRANSLATION");
    });
    expect(await translateSelection({ text: "Selected paragraph.", context: "UNSELECTED_CONTEXT" }, { ...config, model: "deepseek-v4-flash" }, signal(), fetcher)).toBe("ONLY_SELECTED_TRANSLATION");
    expect(fetcher.mock.calls.every(([, init]) => !String(init.body).includes("UNSELECTED_CONTEXT"))).toBe(true);
  });
  it("does not hand surrounding context to alternative paragraph translators", async () => {
    const document = buildDocument({ content: [{ content: [{ text: "Unselected context. Selected one. Selected two." }] }] }, "scope");
    const fragments = document.sentences.slice(1).map(sentence => ({ sentence, start: 0, end: sentence.text.length }));
    const translate = vi.fn(async (request: { text: string; context?: string }) => request.context ? "WRONG_CONTEXT" : request.text);
    const service = new SelectionService({ selectionTranslation: translate, speech: vi.fn(), insight: async () => ({ translation: "warm", glosses: [], contextTruncated: false }) });
    const text = fragments.map(fragment => fragment.sentence.text).join(" ");
    expect(await service.translate({ text, kind: "paragraph", fragments }, signal())).toBe(text);
    expect(translate.mock.calls[0][0]).toEqual({ text }); service.clear();
  });
});
