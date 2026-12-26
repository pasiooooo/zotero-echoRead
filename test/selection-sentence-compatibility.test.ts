import { describe, expect, it, vi } from "vitest";
import { analyzeSelection } from "../src/selection-analysis";
import { InvalidReply } from "../src/http";
import { sentenceReplyCases } from "./fixtures/selection-replies";
import type { Fetcher } from "../src/types";

const config = { key: "test", model: "example-translator", baseUrl: "https://example.test/v1" };
const signal = () => new AbortController().signal;
const reply = (content: string) => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }));
const grammar = [[0, "主语", "岩石"], [1, 2, "谓语", "移动"]];
const summary = [[0, 2, "完整句子", "岩石移动。"]];
const analyze = (content: string) => analyzeSelection({ kind: "sentence", text: "Rocks move." }, config, signal(), async () => reply(content));

describe("sentence protocol compatibility", () => {
  it.each(sentenceReplyCases)("accepts a synthetic stop-finished reply for $text without a retry", async fixture => {
    const fetcher = vi.fn<Fetcher>(async () => reply(fixture.content));
    const result = await analyzeSelection({ kind: "sentence", text: fixture.text, sentences: [fixture.text] }, config, signal(), fetcher);
    expect(result.blocks).toHaveLength(fixture.blocks);
    expect(result.blocks.map(block => block.text).join(" ").replace(/\s/gu, "")).toBe(fixture.text.replace(/\s/gu, ""));
    expect(result.sentences?.[0].blocks).toEqual(result.blocks);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(JSON.parse(String(fetcher.mock.calls[0][1].body)).messages[1].content);
    expect(payload.units).toHaveLength(fixture.units);
  });

  it.each([
    `${JSON.stringify(grammar)},${JSON.stringify(summary)}`,
    `${JSON.stringify(grammar)},${JSON.stringify(summary)}]`,
    JSON.stringify([grammar, summary]),
    JSON.stringify({ blocks: grammar, summary: "岩石移动。" })
  ])("retains detailed grammar beside an explicitly redundant whole-sentence summary: %s", async content => {
    const result = await analyze(content);
    expect(result.blocks.map(block => block.text)).toEqual(["Rocks", "move."]);
    expect(result.blocks.every(block => block.role !== "完整句子")).toBe(true);
  });

  it.each([
    JSON.stringify([[1, "主语", "缺少开头"], [2, "谓语", "末尾"]]),
    JSON.stringify([[0, "主语", "重复"], [0, 2, "谓语", "重复"]]),
    JSON.stringify([[0, "主语", "岩石"], [1, 3, "谓语", "越界"]]),
    JSON.stringify([[0, "主语", "岩石"], [1, "谓语", "遗漏末尾"]]),
    JSON.stringify([[0, 1, "缺少释义"], [2, "标点", ""]]),
    `${JSON.stringify(grammar)}]`,
    `${JSON.stringify(grammar)},${JSON.stringify([[0, 2, "谓语", "另一个结构答案"]])}]`,
    `${JSON.stringify(grammar)},${JSON.stringify([[0, 1, "完整句子", "未覆盖整句"]])}]`,
    `${JSON.stringify(grammar)},${JSON.stringify(summary)}]]`,
    JSON.stringify(summary),
    `${JSON.stringify([[0, "主语", "缺少谓语"], [2, "标点", "."]])},${JSON.stringify(summary)}`,
    `${JSON.stringify(grammar)},[[0,2,"完整句子","截断`,
    `[${JSON.stringify(grammar)},${JSON.stringify(summary)}`,
    `${JSON.stringify(grammar)},${JSON.stringify(grammar)}`
  ])("rejects missing, ambiguous or genuinely truncated content: %s", async content => {
    await expect(analyze(content)).rejects.toBeInstanceOf(InvalidReply);
  });

  it("normalizes English paragraph roles to the same displayed prefixes", async () => {
    const sentences = ["Background exists.", "A problem remains.", "Evidence follows."];
    const result = await analyzeSelection({ kind: "paragraph", text: sentences.join(" "), sentences }, config, signal(),
      async () => reply(JSON.stringify([[0, "background", "背景"], [1, "problem", "问题"], [2, "evidence", "论据"]])));
    expect(result.blocks.map(block => block.role)).toEqual(["背景", "问题", "论据"]);
  });
});
