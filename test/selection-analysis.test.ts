import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { InvalidReply } from "../src/http";
import { createProviders } from "../src/providers";
import { defaultConfig } from "../src/profiles";
import { analyzeSelection, groupAnalysisSentences, type AnalysisBlock, type SelectionAnalysis, type SelectionAnalysisRequest } from "../src/selection-analysis";
import type { Fetcher } from "../src/types";

const config = { key: "test", model: "structure-test", baseUrl: "https://example.test/v1" };
const request: SelectionAnalysisRequest = { kind: "sentence", text: "The rock deforms." };
const result: SelectionAnalysis = { summary: "岩石发生变形。", blocks: [
  { text: "The rock", role: "主语", meaning: "岩石" }, { text: "deforms", role: "谓语", meaning: "变形" }, { text: ".", role: "标点", meaning: "" }
] };
const response = (content: unknown, finishReason = "stop") => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: finishReason }] }));
const fetchReply = (value: unknown) => vi.fn<Fetcher>(async () => response(JSON.stringify(value)));
const signal = () => new AbortController().signal;

afterEach(() => vi.unstubAllGlobals());

describe("source-grounded selection structure analysis", () => {
  it("groups each returned meaning with its source sentence and repairs a cross-sentence block", async () => {
    const sentences = ["The rock deforms.", "This suggests creep."], text = sentences.join(" ");
    let calls = 0;
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      expect(JSON.parse(body.messages[1].content).sentences).toEqual(sentences);
      return response(JSON.stringify(++calls === 1 ? [{ text, role: "结果", meaning: "跨句合并" }]
        : sentences.map((text, index) => ({ text, role: index ? "解释" : "结果", meaning: index ? "提示蠕变" : "观察变形" }))));
    });
    const analysis = await analyzeSelection({ kind: "paragraph", text, sentences }, config, signal(), fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(analysis.sentences?.map(sentence => sentence.blocks[0].meaning)).toEqual(["观察变形", "提示蠕变"]);
    expect(() => groupAnalysisSentences([{ text, role: "结果", meaning: "合并" }], sentences)).toThrow(/边界/);
  });
  it("keeps nested clause structure and only returns the validated fields", async () => {
    const blocks: AnalysisBlock[] = [{ text: "The rock", role: "主语", meaning: "岩石" }, { text: "that deforms", role: "定语从句", meaning: "发生变形的", isClause: true,
      children: [{ text: "that", role: "主语", meaning: "指岩石" }, { text: "deforms", role: "谓语", meaning: "变形" }] }];
    const value = { summary: "岩石及其变形。", blocks, unrelated: "ignored" };
    expect(await analyzeSelection({ kind: "sentence", text: "The rock that deforms" }, config, signal(), fetchReply(value))).toEqual({ summary: value.summary, blocks });
  });

  it("normalizes PDF line-break spacing while preserving the selected source excerpts", async () => {
    expect(await analyzeSelection({ ...request, text: "The\nrock deforms." }, config, signal(), fetchReply(result)))
      .toEqual({ ...result, blocks: [{ ...result.blocks[0], text: "The\nrock" }, ...result.blocks.slice(1)] });
  });

  it("requests and returns paragraph intent and the relationships between argument parts", async () => {
    const value: SelectionAnalysis = { summary: "先观察再解释。", blocks: [
      { text: "The rock deforms.", role: "结果", meaning: "岩石变形。", intent: "报告观察结果。", relation: "" },
      { text: "This suggests creep.", role: "解释", meaning: "这提示蠕变。", intent: "由结果提出解释，保留推测语气。", relation: "依据前一观察作推断。" }
    ] };
    const fetcher = fetchReply(value);
    expect(await analyzeSelection({ kind: "paragraph", text: "The rock deforms. This suggests creep." }, config, signal(), fetcher)).toEqual(value);
    const body = JSON.parse(String(fetcher.mock.calls[0][1].body));
    expect(body.messages[0].content).toContain("表达意图");
    expect(body.messages[0].content).toContain("不对作者心理");
    expect(body.messages[0].content).toContain("连续阅读的逻辑块");
    expect(body.messages[0].content).toContain("不要为每块生成长段落释义");
  });

  it("repairs malformed output once using the same original selection and target language", async () => {
    let calls = 0;
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body)), payload = JSON.parse(body.messages[1].content);
      expect(payload).toMatchObject({ targetLanguage: "ja", kind: "sentence", target: request.text });
      expect(body.messages[0].content).toContain('"ja"');
      expect(body.messages[0].content).not.toContain("使用简体中文");
      return response(++calls === 1 ? "incomplete{" : JSON.stringify(result));
    });
    expect(await analyzeSelection(request, { ...config, targetLanguage: "ja" }, signal(), fetcher)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).messages).toHaveLength(3);
  });

  it.each(["malformed", "hallucinated", "reversed", "invalid role", "invalid shape"])("rejects %s analysis after one repair", async shape => {
    const value = structuredClone(result);
    if (shape === "hallucinated") value.blocks[0].text = "A fabricated source";
    if (shape === "reversed") value.blocks.reverse();
    if (shape === "invalid role") Object.assign(value.blocks[0], { role: 5 });
    if (shape === "invalid shape") Object.assign(value.blocks[0], { meaning: 5 });
    const fetcher = shape === "malformed" ? vi.fn<Fetcher>(async () => response("{invalid")) : fetchReply(value);
    await expect(analyzeSelection(request, config, signal(), fetcher)).rejects.toBeInstanceOf(InvalidReply);
    if (shape === "malformed") expect(fetcher.mock.calls.length).toBeLessThanOrEqual(24);
    else expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects a child that belongs to the source but falls outside its parent", async () => {
    const value = structuredClone(result);
    value.blocks[0] = { text: "The rock", role: "主语从句", meaning: "岩石", isClause: true, children: [{ text: "deforms", role: "谓语", meaning: "变形" }] };
    await expect(analyzeSelection(request, config, signal(), fetchReply(value))).rejects.toBeInstanceOf(InvalidReply);
  });

  it("bounds nested levels and the total number of returned blocks", async () => {
    const chain = (depth: number): AnalysisBlock => depth === 1 ? { text: "rock", role: "主语", meaning: "岩石" }
      : { text: "rock", role: "主语从句", meaning: "岩石", isClause: true, children: [chain(depth - 1)] };
    expect((await analyzeSelection({ kind: "sentence", text: "rock" }, config, signal(), fetchReply({ summary: "岩石", blocks: [chain(4)] }))).blocks).toHaveLength(1);
    await expect(analyzeSelection({ kind: "sentence", text: "rock" }, config, signal(), fetchReply({ summary: "岩石", blocks: [chain(5)] }))).rejects.toBeInstanceOf(InvalidReply);
    const blocks = Array.from({ length: 129 }, () => ({ text: "rock", role: "主语", meaning: "岩石" }));
    await expect(analyzeSelection({ kind: "sentence", text: blocks.map(b => b.text).join(" ") }, config, signal(), fetchReply({ summary: "岩石", blocks }))).rejects.toBeInstanceOf(InvalidReply);
  });

  it("accepts minimal paragraph blocks without a summary, intent or relation envelope", async () => {
    const blocks = [{ text: request.text, role: "结果", meaning: "报告岩石发生变形" }], fetcher = fetchReply(blocks);
    expect(await analyzeSelection({ ...request, kind: "paragraph" }, config, signal(), fetcher)).toEqual({ summary: "", blocks });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("bounds input, context and model response size", async () => {
    const fetcher = fetchReply(result);
    await expect(analyzeSelection({ ...request, text: "x".repeat(6001) }, config, signal(), fetcher)).rejects.toThrow(/6000/);
    expect(fetcher).not.toHaveBeenCalled();
    await analyzeSelection({ ...request, context: "c".repeat(5000) }, config, signal(), fetcher);
    expect(JSON.parse(JSON.parse(String(fetcher.mock.calls[0][1].body)).messages[1].content).context).toHaveLength(600);
    await expect(analyzeSelection(request, config, signal(), vi.fn<Fetcher>(async () => response(" ".repeat(128_001))))).rejects.toBeInstanceOf(InvalidReply);
  });

  it("accepts complete source-covered JSON even when the service reports its output budget exhausted", async () => {
    const fetcher = vi.fn<Fetcher>(async () => response(JSON.stringify(result), "length"));
    expect(await analyzeSelection(request, config, signal(), fetcher)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("accepts a single fenced object and text content parts from compatible APIs", async () => {
    const fetcher = vi.fn<Fetcher>(async () => response([{ type: "text", text: "```json\n" }, { type: "text", text: JSON.stringify(result) + "\n```" }]));
    expect(await analyzeSelection(request, config, signal(), fetcher)).toEqual(result);
  });

  it.each(["thinking prelude", "fenced JSON with prose", "plain JSON with prose", "trailing commas", "upstream array"])("recovers complete %s locally without paying for a retry", async format => {
    const object = JSON.stringify(result);
    const content = format === "thinking prelude" ? `<think>Consider this draft: {"summary":"wrong","blocks":[]}</think>\n${object}`
      : format === "fenced JSON with prose" ? `分析如下：\n\`\`\`json\n${object}\n\`\`\`\n以上是句子结构。`
      : format === "plain JSON with prose" ? `下面给出分析结果。\n${object}\n分析结束。`
      : format === "trailing commas" ? object.replace(/\}\]/gu, "},]").replace(/\]\}$/u, "],}")
      : JSON.stringify(result.blocks);
    const fetcher = vi.fn<Fetcher>(async () => response(content));
    expect(await analyzeSelection(request, config, signal(), fetcher)).toEqual(format === "upstream array" ? { ...result, summary: "" } : result);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("includes the actual validation failure and bounded previous output in its corrective request", async () => {
    const invalid = { ...result, blocks: [{ text: "Invented text", role: "主语", meaning: "无效" }] };
    let calls = 0;
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      if (++calls === 1) return response(JSON.stringify(invalid));
      const repair = JSON.parse(body.messages[2].content);
      expect(repair.validationError).toMatch(/不属于原文|顺序/);
      expect(repair.previousOutput).toContain("Invented text");
      expect(body.messages[0].content).toContain('"ja"');
      return response(JSON.stringify(result));
    });
    expect(await analyzeSelection(request, { ...config, model: "diagnostic-repair", targetLanguage: "ja" }, signal(), fetcher)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("never promotes a complete nested block from an incomplete top-level response", async () => {
    const content = JSON.stringify(result).slice(0, -2), fetcher = vi.fn<Fetcher>(async () => response(content));
    await expect(analyzeSelection(request, config, signal(), fetcher)).rejects.toBeInstanceOf(InvalidReply);
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(2); expect(fetcher.mock.calls.length).toBeLessThanOrEqual(24);
  });

  it("rejects ambiguous complete answers instead of silently selecting one", async () => {
    const content = `${JSON.stringify(result)}\n${JSON.stringify({ ...result, summary: "不同的概括" })}`;
    await expect(analyzeSelection(request, config, signal(), vi.fn<Fetcher>(async () => response(content)))).rejects.toThrow(/多个|唯一/);
  });

  it("preserves braces, commas and escaped quotes inside JSON strings while removing trailing commas", async () => {
    const value = { ...result, summary: '保留 "{ [ ,} ] }" 和 \\ 字符' };
    const content = JSON.stringify(value).slice(0, -1) + ",}";
    expect(await analyzeSelection(request, config, signal(), vi.fn<Fetcher>(async () => response(content)))).toEqual(value);
  });

  it.each([`{"draft":${JSON.stringify(result)}`, `<think>${JSON.stringify(result)}`])("rejects complete-looking answers hidden inside an unfinished outer response", async content => {
    await expect(analyzeSelection(request, config, signal(), vi.fn<Fetcher>(async () => response(content)))).rejects.toBeInstanceOf(InvalidReply);
  });

  it.each([
    `{"wrapper":]${JSON.stringify(result)}}`,
    `草稿如下：<think>${JSON.stringify(result)}`,
    `${JSON.stringify(result)}\n{"another":`
  ])("rejects malformed outer containers and unfinished reasoning even when a valid-looking answer is present", async content => {
    const fetcher = vi.fn<Fetcher>(async () => response(content));
    await expect(analyzeSelection(request, config, signal(), fetcher)).rejects.toBeInstanceOf(InvalidReply);
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(2); expect(fetcher.mock.calls.length).toBeLessThanOrEqual(24);
  });

  it("skips completed reasoning after prose without treating its JSON example as another answer", async () => {
    const content = `草稿如下：<think>${JSON.stringify(result)}</think>\n最终结果：\n\`\`\`json\n${JSON.stringify(result)}\n\`\`\``;
    const fetcher = vi.fn<Fetcher>(async () => response(content));
    expect(await analyzeSelection(request, config, signal(), fetcher)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves literal thinking tags inside JSON strings", async () => {
    const value = { ...result, summary: '原样保留 <think>、</analysis> 和 "{unclosed" 文本' };
    const fetcher = vi.fn<Fetcher>(async () => response(JSON.stringify(value)));
    expect(await analyzeSelection(request, config, signal(), fetcher)).toEqual(value);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("bounds invalid-output feedback while retaining both ends and the concrete error", async () => {
    let calls = 0;
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      if (++calls === 1) return response("start-of-invalid-output " + "x".repeat(50_000) + " end-of-invalid-output");
      const repair = JSON.parse(body.messages[2].content);
      expect(repair.previousOutput.length).toBeLessThanOrEqual(2048);
      expect(repair.previousOutput).toMatch(/^start-of-invalid-output/u);
      expect(repair.previousOutput).toMatch(/end-of-invalid-output$/u);
      expect(repair.omittedCharacters).toBeGreaterThan(38_000);
      expect(repair.validationError).toMatch(/可解析的 JSON/);
      return response(JSON.stringify(result));
    });
    expect(await analyzeSelection(request, { ...config, model: "bounded-invalid-feedback" }, signal(), fetcher)).toEqual(result);
  });

  it("cancels before fetch and after an aborted provider finishes without retrying", async () => {
    const controller = new AbortController(), fetcher = fetchReply(result);
    controller.abort();
    await expect(analyzeSelection(request, config, controller.signal, fetcher)).rejects.toThrow(/cancel/i);
    expect(fetcher).not.toHaveBeenCalled();
    const pending = new AbortController(), finishing = vi.fn<Fetcher>(async () => { pending.abort(); return response(JSON.stringify(result)); });
    await expect(analyzeSelection(request, config, pending.signal, finishing)).rejects.toThrow(/cancel/i);
    expect(finishing).toHaveBeenCalledTimes(1);
  });

  it("uses the existing HTTP policy and does not retry authorization failures", async () => {
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test");
      return new Response("denied", { status: 401 });
    });
    await expect(analyzeSelection(request, config, signal(), fetcher)).rejects.toThrow(/401/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("minimal upstream-compatible array requests", () => {
  it("keeps an unknown provider's already valid plain response to one ordinary request", async () => {
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      expect(JSON.parse(String(init.body)).response_format).toBeUndefined();
      return response(JSON.stringify(result));
    });
    expect(await analyzeSelection(request, { ...config, model: "no-unnecessary-probe" }, signal(), fetcher)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("repairs the same minimal array without forcing incompatible JSON object mode", async () => {
    let calls = 0;
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      if (++calls === 1) { expect(body.response_format).toBeUndefined(); return response("{incomplete"); }
      expect(body.response_format).toBeUndefined();
      if (calls === 2) expect(JSON.parse(body.messages[2].content).previousOutput).toBe("{incomplete");
      else expect(body.messages).toHaveLength(2);
      return response(JSON.stringify(result));
    });
    const settings = { ...config, model: "confirmed-json-object" };
    expect(await analyzeSelection(request, settings, signal(), fetcher)).toEqual(result);
    expect(await analyzeSelection(request, settings, signal(), fetcher)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("requests compact indexed units without repeating original text in the response schema", async () => {
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body)), prompt = body.messages[0].content;
      expect(body.response_format).toBeUndefined();
      expect(prompt).toContain("一个完整JSON数组"); expect(prompt).toContain("不重复输出原文");
      expect(JSON.parse(body.messages[1].content).units).toEqual([[0, "The"], [1, "rock"], [2, "deforms"], [3, "."]]);
      expect(prompt).not.toMatch(/summary|intent|relation/);
      expect(body.max_tokens).toBe(8192);
      return response(JSON.stringify(result.blocks));
    });
    expect(await analyzeSelection(request, config, signal(), fetcher)).toEqual({ summary: "", blocks: result.blocks });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not hide unrelated bad-request errors behind a compatibility fallback", async () => {
    let calls = 0;
    const fetcher = vi.fn<Fetcher>(async () => ++calls === 1 ? response("invalid")
      : new Response(JSON.stringify({ error: { message: "model not found" } }), { status: 400 }));
    await expect(analyzeSelection(request, { ...config, model: "unrelated-http-error" }, signal(), fetcher)).rejects.toThrow(/400/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not expose a repaired result when cancellation arrives during that request", async () => {
    let calls = 0;
    const controller = new AbortController();
    const fetcher = vi.fn<Fetcher>(async () => {
      if (++calls === 1) return response("invalid");
      controller.abort();
      return response(JSON.stringify(result.blocks));
    });
    await expect(analyzeSelection(request, { ...config, model: "abort-json-probe" }, controller.signal, fetcher)).rejects.toThrow(/cancel/i);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("retains the HTTP retry policy without inventing a malformed-output repair", async () => {
    let calls = 0;
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      expect(body.messages).toHaveLength(2); expect(body.response_format).toBeUndefined();
      return ++calls === 1 ? new Response("temporarily unavailable", { status: 503 }) : response(JSON.stringify(result));
    });
    expect(await analyzeSelection(request, { ...config, model: "transient-http-retry" }, signal(), fetcher)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("realistic upstream-shaped analysis replies", () => {
  it("accepts the reference project's nested block array and maps cosmetic punctuation back to the exact source", async () => {
    const text = 'The model, which explains pressure–solution creep, remains “robust”.';
    const blocks = [
      { text: "The model", role: "主語（Subject）", meaning: "该模型", isClause: null, children: null },
      { text: ",", role: "punctuation", meaning: null },
      { text: "which explains pressure-solution creep", role: "定语从句", meaning: "解释压溶蠕变", isClause: true, children: [
        { text: "which", role: "subject", meaning: "指模型" }, { text: "explains", role: "predicate", meaning: "解释" },
        { text: "pressure-solution creep", role: "object", meaning: "压溶蠕变" }
      ] },
      { text: ",", role: "标点", meaning: "" }, { text: "remains", role: "系动词", meaning: "保持" },
      { text: '"robust"', role: "表语", meaning: "稳健" }, { text: ".", role: "标点符号", meaning: "" }
    ];
    const fetcher = fetchReply(blocks), value = await analyzeSelection({ kind: "sentence", text }, config, signal(), fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1); expect(value.summary).toBe("");
    expect(value.blocks[0]).toEqual({ text: "The model", role: "主语", meaning: "该模型" });
    expect(value.blocks[2].text).toBe("which explains pressure–solution creep");
    expect(value.blocks[2].children?.[2]).toEqual({ text: "pressure–solution creep", role: "宾语", meaning: "压溶蠕变" });
    expect(value.blocks[4].role).toBe("谓语"); expect(value.blocks[5].text).toBe("“robust”"); expect(value.blocks[6].role).toBe("标点");
  });

  it("keeps reasonable new role labels and ignores absent or malformed optional metadata", async () => {
    const value = { summary: null, blocks: [{ text: request.text, role: "条件限定", meaning: "限定模型结论", intent: null, relation: 5, children: [], isClause: "" }] };
    const fetcher = fetchReply(value);
    expect(await analyzeSelection({ ...request, kind: "paragraph" }, config, signal(), fetcher))
      .toEqual({ summary: "", blocks: [{ text: request.text, role: "条件限定", meaning: "限定模型结论" }] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("accepts flat clauses without optional children and nested real clauses without a redundant boolean flag", async () => {
    const flat = [{ text: request.text, role: "主句", meaning: "岩石变形", isClause: true }];
    expect((await analyzeSelection(request, config, signal(), fetchReply(flat))).blocks[0]).toEqual(flat[0]);
    const nested = [{ text: "which deforms", role: "relative clause", meaning: "发生变形的", children: [
      { text: "which", role: "主语", meaning: "该物体" }, { text: "deforms", role: "谓语", meaning: "变形" }
    ] }];
    expect((await analyzeSelection({ kind: "sentence", text: "which deforms" }, config, signal(), fetchReply(nested))).blocks[0])
      .toMatchObject({ role: "定语从句", isClause: true, children: nested[0].children });
  });

  it("normalizes ligatures, width and ellipsis without returning invented source spelling", async () => {
    const text = "The ﬁnite model…", blocks = [{ text: "The finite model", role: "主语", meaning: "有限模型" }, { text: "...", role: "标点", meaning: "" }];
    expect((await analyzeSelection({ kind: "sentence", text }, config, signal(), fetchReply(blocks))).blocks.map(block => block.text)).toEqual(["The ﬁnite model", "…"]);
  });

  it("does not normalize changed numerical or lexical evidence into the source", async () => {
    const fetcher = fetchReply([{ text: "strain 5", role: "结果", meaning: "无效" }]);
    await expect(analyzeSelection({ kind: "paragraph", text: "strain 0.5" }, config, signal(), fetcher)).rejects.toThrow(/不属于原文/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("retains bounded transient diagnostics after an incomplete reply without guessing missing JSON", async () => {
    const raw = '[{"text":"The rock","role":"主语","meaning":"岩石"}';
    let caught: unknown;
    try { await analyzeSelection(request, config, signal(), vi.fn<Fetcher>(async () => response(raw))); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(InvalidReply);
    expect(caught).toMatchObject({ validationReason: expect.stringContaining("未闭合"), responseExcerpt: expect.stringContaining(raw) });
    expect(caught).toMatchObject({ responseExcerpt: expect.stringContaining("输出预算：8192") });
  });
});

describe("translation-only provider factory", () => {
  it("supports selection translation and analysis with no speech profile for any source language", async () => {
    const current = defaultConfig();
    current.speechProfiles = []; current.activeSpeechProfileId = "missing";
    Object.assign(current.translationProfiles[0], config);
    const providers = createProviders(current, { language: "fr", translationOnly: true });
    expect(providers.audioScope).toBe("");
    expect(() => createProviders(current, { language: "fr" })).toThrow(/语音配置/);
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      return response(JSON.stringify(body.messages[0].content.includes("语法结构") ? result : { translation: "岩石变形。", glosses: [] }));
    });
    vi.stubGlobal("fetch", fetcher);
    const sentence = buildDocument({ content: [{ content: [{ text: request.text }] }] }, "test").sentences[0];
    expect((await providers.insight(sentence, signal())).translation).toBe("岩石变形。");
    expect(await providers.selectionAnalysis!(request, signal())).toEqual(result);
    await expect(providers.speech(sentence, signal())).rejects.toThrow(/不能生成语音/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("preserves the shared insight scope across translation-only and playback providers", () => {
    const current = defaultConfig(); Object.assign(current.translationProfiles[0], config);
    expect(createProviders(current, { language: "en", translationOnly: true }).insightScope).toBe(createProviders(current, { language: "en" }).insightScope);
  });
});
