import { describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { analyze } from "../src/translation";
import { translateSelection } from "../src/selection-translation";
import { analyzeSelection } from "../src/selection-analysis";
import { isSimplifiedChinese } from "../src/profiles";
import { toSimplifiedChinese } from "../src/simplified-chinese";
import { SelectionReader } from "../src/selection-reader";
import type { AudioOutput, Providers } from "../src/engine";
import type { Fetcher } from "../src/types";

const config = { key: "test", model: "translator", baseUrl: "https://example.test/v1" };
const signal = () => new AbortController().signal;
const sentence = (text = "The rock deforms under pressure.") =>
  buildDocument({ content: [{ content: [{ text }] }] }, "zh-doc").sentences[0];
const jsonReply = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }));

describe("Simplified Chinese normalization and cache scope invalidation", () => {
  it("recognizes simplified vs traditional Chinese BCP-47 tags", () => {
    expect(isSimplifiedChinese("zh")).toBe(true);
    expect(isSimplifiedChinese("zh-CN")).toBe(true);
    expect(isSimplifiedChinese("zh-Hans")).toBe(true);
    expect(isSimplifiedChinese("zh-SG")).toBe(true);
    expect(isSimplifiedChinese("zh-Hant")).toBe(false);
    expect(isSimplifiedChinese("zh-TW")).toBe(false);
    expect(isSimplifiedChinese("zh-HK")).toBe(false);
    expect(isSimplifiedChinese("ja")).toBe(false);
  });

  it("normalizes traditional Chinese prose and academic terms without corrupting simplified prose", () => {
    const trad = "為了理解氣溫變化的影響，我們假設花園的面積保持恆定，並記錄了土壤於夏季的溫度特徵與複雜的變化趨勢，隨後給出結論。";
    expect(toSimplifiedChinese(trad))
      .toBe("为了理解气温变化的影响，我们假设花园的面积保持恒定，并记录了土壤于夏季的温度特征与复杂的变化趋势，随后给出结论。");

    const alreadySimplified = "该著作显著覆盖了干湿交替条件下的特征变化，并凭借反复观测验证结果。";
    expect(toSimplifiedChinese(alreadySimplified)).toBe(alreadySimplified);

    expect(toSimplifiedChinese("乾燥、重覆、回覆、夥伴、藉口、看著、隨著、由於")).toBe("干燥、重复、回复、伙伴、借口、看着、随着、由于");
  });

  it("normalizes accidental traditional Chinese in sentence translation, streaming progress, passage translation and structure analysis", async () => {
    const target = sentence("The pressure increases.");
    const seen: string[] = [];
    const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify({
      translation: "壓力隨時間顯著增加，隨後趨於穩定。",
      glosses: [{ tokenIds: ["w1"], meaning: "壓力" }, { tokenIds: ["w2"], meaning: "增加" }]
    }) } }] })}\r\n\r\ndata: [DONE]\r\n\r\n`;
    const streamFetcher = vi.fn<Fetcher>(async () => new Response(sse, { headers: { "Content-Type": "text/event-stream" } }));
    const insight = await analyze(target, { ...config, targetLanguage: "zh" }, signal(), streamFetcher, 1, v => seen.push(v.translation));
    expect(insight.translation).toBe("压力随时间显著增加，随后趋于稳定。");
    expect(insight.glosses[0].meaning).toBe("压力");
    expect(seen).toEqual(["压力随时间显著增加，随后趋于稳定。"]);

    const passageFetcher = vi.fn<Fetcher>(async () => jsonReply("為了簡化計算，我們假設花園面積保持恆定。"));
    expect(await translateSelection({ text: "For simplicity, we assume a constant garden area." }, { ...config, targetLanguage: "zh-CN" }, signal(), passageFetcher))
      .toBe("为了简化计算，我们假设花园面积保持恒定。");

    const analysisFetcher = vi.fn<Fetcher>(async () => jsonReply(JSON.stringify([
      [0, 1, "主语", "這個壓力"], [2, 3, "谓语", "顯著增加"]
    ])));
    const analysis = await analyzeSelection({ kind: "sentence", text: "The pressure increases." }, { ...config, targetLanguage: "zh" }, signal(), analysisFetcher);
    expect(analysis.blocks.map(b => b.meaning)).toEqual(["这个压力", "显著增加"]);
    expect(analysis.blocks.map(b => b.text)).toEqual(["The pressure", "increases."]);
  });

  it("preserves traditional Chinese when targetLanguage explicitly requests zh-Hant or zh-TW", async () => {
    const target = sentence("The pressure increases.");
    const trad = "壓力隨時間增加。";
    const fetcher = vi.fn<Fetcher>(async () => jsonReply(JSON.stringify({ translation: trad, glosses: [{ tokenIds: ["w1"], meaning: "壓力" }] })));
    const insight = await analyze(target, { ...config, targetLanguage: "zh-Hant" }, signal(), fetcher);
    expect(insight.translation).toBe(trad);
    expect(insight.glosses[0].meaning).toBe("壓力");

    const passageFetcher = vi.fn<Fetcher>(async () => jsonReply(trad));
    expect(await translateSelection({ text: "The pressure increases." }, { ...config, targetLanguage: "zh-TW" }, signal(), passageFetcher)).toBe(trad);
  });

  it("invalidates shared selection cache automatically when provider insightScope changes", async () => {
    const s = sentence("The pressure increases.");
    const audio: AudioOutput = { currentTime: 0, ended() {}, error() {}, load() {}, async play() {}, pause() {}, stop() {}, setRate() {} };
    const reader = new SelectionReader({
      prepare: async () => ({} as any), language: async () => "en", selected: () => true,
      providerFactory: () => { throw new Error("unused"); }, createAudio: () => audio,
      playbackActive: () => false, beforePronunciation: () => {}
    });
    const firstInsight = vi.fn(async () => ({ translation: "舊譯文", glosses: [], contextTruncated: false }));
    const secondInsight = vi.fn(async () => ({ translation: "新译文", glosses: [], contextTruncated: false }));
    const p1: Providers = { speech: async () => ({ audio: new Blob(), timings: [] }), insight: firstInsight, insightScope: "scope-v1" };
    const p2: Providers = { speech: async () => ({ audio: new Blob(), timings: [] }), insight: secondInsight, insightScope: "scope-v2" };

    const wrapped1 = reader.wrap(p1, 2);
    expect((await wrapped1.insight(s, signal())).translation).toBe("舊譯文");
    expect((await wrapped1.insight(s, signal())).translation).toBe("舊譯文");
    expect(firstInsight).toHaveBeenCalledTimes(1);

    const wrapped2 = reader.wrap(p2, 2);
    expect((await wrapped2.insight(s, signal())).translation).toBe("新译文");
    expect(secondInsight).toHaveBeenCalledTimes(1);
    reader.dispose();
  });
});
