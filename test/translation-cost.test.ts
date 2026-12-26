// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { Engine, type AudioOutput } from "../src/engine";
import { defaultConfig } from "../src/profiles";
import { createProviders } from "../src/providers";
import { SelectionService } from "../src/selection-service";
import { fragmentSentence, type TextSelection } from "../src/selection-model";
import { analyze, PROMPT_VERSION } from "../src/translation";
import type { Fetcher, SentenceInsight, SentenceRef, SpeechClip, SpeechProtocol } from "../src/types";

const translation = { key: "test-translation", baseUrl: "https://translation.example/v1", model: "test-model", targetLanguage: "zh" };
const signal = () => new AbortController().signal;
const model = (text = "The rock deforms.") => buildDocument({ content: [{ content: [{ text }] }] }, "translation-cost");
const json = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
const reply = (text = "岩石发生形变。") => JSON.stringify({ translation: text, glosses: [{ tokenIds: ["w1"], meaning: "岩石" }] });
const configured = (protocol: SpeechProtocol = "openai-speech") => {
  const config = defaultConfig();
  Object.assign(config.translationProfiles[0], translation);
  Object.assign(config.speechProfiles[0], { protocol, model: "test-speech", key: "test-speech-key" });
  config.speechProfiles[0].voices.en.voiceId = "test-voice";
  return config;
};
const selection = (sentence: SentenceRef, text = sentence.text, kind: TextSelection["kind"] = "sentence"): TextSelection => {
  const start = sentence.text.indexOf(text);
  return { text, kind, fragments: [{ sentence, start, end: start + text.length }] };
};
class Output implements AudioOutput {
  currentTime = 0; ended = () => {}; error = (_message: string) => {};
  load(_clip: SpeechClip) {} async play() {} pause() {} stop() {} setRate(_rate: number) {}
}

afterEach(() => vi.unstubAllGlobals());

describe("only request meanings that playback can display", () => {
  it.each(["openai-speech", "openai-realtime", "index"] as const)("omits tokens and glossary instructions for %s in either initialization order", async protocol => {
    const config = configured(protocol), target = model().sentences[0];
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const request = JSON.parse(String(init.body)), payload = JSON.parse(request.messages[1].content);
      expect(payload).toEqual({ targetLanguage: "zh", before: "", target: target.text, after: "" });
      expect(request.messages[0].content).toContain('Return ONLY JSON: {"translation":"..."}');
      expect(request.messages[0].content).not.toContain("for every supplied word token");
      expect(request.messages[0].content).not.toContain("provided ID");
      // A service can ignore instructions. Such unsolicited meanings do not enter the shared cache.
      return json(reply());
    });
    vi.stubGlobal("fetch", fetcher);
    const reading = createProviders(config, { language: "en" }), selected = createProviders(config, { language: "en", translationOnly: true });
    expect(reading.insightScope).toBe(selected.insightScope);
    expect(JSON.parse(reading.insightScope!).slice(-2)).toEqual([PROMPT_VERSION, "translation-only"]);
    for (const provider of [reading, selected]) expect(await provider.insight(target, signal())).toEqual({ translation: "岩石发生形变。", glosses: [], contextTruncated: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps Fish and standalone analyze requesting contextual word meanings", async () => {
    const target = model().sentences[0];
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const request = JSON.parse(String(init.body)), payload = JSON.parse(request.messages[1].content);
      expect(payload.tokens).toEqual(target.tokens.map((token, i) => ({ id: `w${i}`, text: token.text })));
      expect(request.messages[0].content).toContain("for every supplied word token");
      return json(reply());
    });
    vi.stubGlobal("fetch", fetcher);
    const fish = createProviders(configured("fish"), { language: "en" });
    const expected = [{ tokenIds: [target.tokens[1].id], meaning: "岩石" }];
    expect((await fish.insight(target, signal())).glosses).toEqual(expected);
    expect((await analyze(target, translation, signal(), fetcher)).glosses).toEqual(expected);
    expect(fish.insightScope).not.toBe(createProviders(configured("openai-speech"), { language: "en" }).insightScope);
  });

  it("allows translation without a configured speech profile and keeps meanings enabled", async () => {
    const config = configured(); config.speechProfiles = []; config.activeSpeechProfileId = "missing";
    const target = model().sentences[0], provider = createProviders(config, { language: "en", translationOnly: true });
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      expect(JSON.parse(JSON.parse(String(init.body)).messages[1].content).tokens).toHaveLength(3);
      return json(reply());
    });
    vi.stubGlobal("fetch", fetcher);
    expect(provider.audioScope).toBe("");
    expect((await provider.insight(target, signal())).glosses[0].meaning).toBe("岩石");
  });

  it("does not reintroduce glossary output during a malformed-response repair", async () => {
    const target = model().sentences[0];
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const request = JSON.parse(String(init.body)), payload = JSON.parse(request.messages[1].content);
      expect(payload).not.toHaveProperty("tokens"); expect(payload).not.toHaveProperty("glossMode");
      expect(request.messages[0].content).not.toContain("provided ID");
      if (fetcher.mock.calls.length === 1) return new Response(JSON.stringify({ choices: [{ message: { content: "{" }, finish_reason: "length" }] }));
      expect(request.messages[2].content).toContain('Return only {"translation":"..."}');
      expect(request.messages[2].content).not.toContain("Each gloss must");
      expect(request.messages[2].content).not.toContain("omit unavailable glosses");
      return json(reply());
    });
    expect((await analyze(target, translation, signal(), fetcher, 2, undefined, false)).glosses).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("publishes the completed translation while ignoring a streamed unsolicited glossary", async () => {
    const progress = vi.fn<(value: SentenceInsight) => void>(), target = model().sentences[0];
    const frames = ['{"translation":"岩石发生形变。","glosses":[', '{"tokenIds":["w1"],"meaning":"岩石"}', "]}"];
    const fetcher: Fetcher = async () => new Response(new ReadableStream({ start(controller) {
      for (const content of frames) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
      controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n")); controller.close();
    } }), { headers: { "Content-Type": "text/event-stream" } });
    const result = await analyze(target, translation, signal(), fetcher, 2, progress, false);
    expect(result).toEqual({ translation: "岩石发生形变。", glosses: [], contextTruncated: false });
    expect(progress).toHaveBeenCalledWith(result);
    expect(progress.mock.calls.every(([value]) => value.glosses.length === 0)).toBe(true);
  });

  it("keeps the target separate from neighboring context and repairs a translation that includes its following sentence", async () => {
    const document = model("The rock deforms. The sample fractures under increasing pressure."), target = document.sentences[0], progress = vi.fn();
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const request = JSON.parse(String(init.body)), payload = JSON.parse(request.messages[1].content);
      expect(payload.target).toBe(target.text); expect(payload.after).toBe(document.sentences[1].text);
      if (fetcher.mock.calls.length === 1) return json('{"translation":"岩石发生形变。样品在逐渐增大的压力下破裂。"}');
      expect(request.messages[2].content).toContain("continued into the text after the target sentence");
      expect(request.messages[2].content).not.toContain("Each gloss must");
      return json('{"translation":"岩石发生形变。"}');
    });
    expect((await analyze(target, translation, signal(), fetcher, 2, progress, false)).translation).toBe("岩石发生形变。");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(progress.mock.calls.some(([value]) => value.translation.includes("样品"))).toBe(false);
  });

  it.each(["selection first", "playback first"])("reuses canonical sentence translation and requests cold word meanings on demand: %s", async order => {
    const config = configured(), document = model(), target = document.sentences[0], targets: string[] = [];
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const payload = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
      expect(payload).not.toHaveProperty("tokens"); targets.push(payload.target);
      if (payload.target === "rock") {
        expect(payload.before).toBe("The"); expect(payload.after).toBe("deforms.");
        return json('{"translation":"岩石"}');
      }
      expect(payload.target).toBe(target.text); return json('{"translation":"岩石发生形变。"}');
    });
    vi.stubGlobal("fetch", fetcher);
    const reading = createProviders(config, { language: "en" }), selected = createProviders(config, { language: "en", translationOnly: true });
    const service = new SelectionService(order === "selection first" ? selected : reading);
    const engine = new Engine(new Output(), service.wrap({ ...reading, speech: async () => ({ audio: new Blob(["audio"]), timings: [], granularity: "none" }) }));
    try {
      if (order === "selection first") expect(await service.translate(selection(target), signal())).toBe("岩石发生形变。");
      await engine.start(document, 0);
      expect(engine.state.status).toBe("playing"); expect(engine.state.insight?.glosses).toEqual([]);
      expect(await service.translate(selection(target), signal())).toBe("岩石发生形变。");
      expect(await service.translate(selection(target, "rock", "word"), signal())).toBe("岩石");
      expect(await service.translate(selection(target, "rock", "word"), signal())).toBe("岩石");
      expect(targets).toEqual([target.text, "rock"]);
    } finally { engine.stop(); service.clear(); }
  });
});

describe("foreground translation latency", () => {
  it("keeps both sides of word context without requesting a redundant glossary", async () => {
    const word = fragmentSentence(selection(model("High pressure deforms rock.").sentences[0], "pressure", "word").fragments[0]);
    const fetcher: Fetcher = async (_url, init) => {
      const body = JSON.parse(String(init.body)), { messages } = body;
      expect(JSON.parse(messages[1].content)).toEqual({ targetLanguage: "zh", before: "High", target: "pressure", after: "deforms rock." });
      expect(messages[0].content).toContain("single target word");
      expect(messages[0].content).not.toContain("glosses");
      expect(body).not.toHaveProperty("thinking"); expect(body).not.toHaveProperty("reasoning_effort");
      return json(JSON.stringify({ translation: "压力" }));
    };
    const result = await analyze(word, translation, signal(), fetcher, 1);
    expect(result.translation).toBe("压力");
  });
  it.each([["deepseek-v4-flash", "thinking"], ["gpt-5-mini", "reasoning_effort"]])("backs off unsupported %s controls without dropping streaming", async (modelName, field) => {
    const requests: any[] = [], input = model().sentences[0];
    const fetcher: Fetcher = async (_url, init) => {
      const request = JSON.parse(String(init.body)); requests.push(request);
      return field in request ? new Response("Unsupported parameter " + field, { status: 400 }) : json(reply());
    };
    const cfg = { ...translation, model: modelName, baseUrl: "https://reject.example/v1" };
    for (let i = 0; i < 2; i++) await analyze(input, cfg, signal(), fetcher, 1);
    expect(requests).toHaveLength(3);
    expect(requests[0]).toHaveProperty(field);
    expect(requests.every(r => r.stream)).toBe(true);
    expect(requests.slice(1).every(r => !(field in r))).toBe(true);
  });
});
