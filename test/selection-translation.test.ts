import { afterEach, describe, expect, it, vi } from "vitest";
import { InvalidReply } from "../src/http";
import { createProviders } from "../src/providers";
import { defaultConfig } from "../src/profiles";
import { translateSelection } from "../src/selection-translation";
import type { Fetcher } from "../src/types";

const config = { key: "test", model: "paragraph-translation", baseUrl: "https://example.test/v1" };
const request = { text: "The rock deforms. This suggests creep.", context: "The sample is under stress." };
const translation = "岩石发生形变。这提示存在蠕变。";
const signal = () => new AbortController().signal;
const response = (content: unknown, reason = "stop") => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: reason }] }));
afterEach(() => vi.unstubAllGlobals());

describe("direct whole-passage translation", () => {
  it("sends the complete selection in one non-streaming request without token or glossary generation", async () => {
    const fetcher = vi.fn<Fetcher>(async (url, init) => {
      expect(url).toBe("https://example.test/v1/chat/completions");
      expect(init.redirect).toBe("error"); expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test");
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ model: config.model, stream: false });
      expect(body.messages).toHaveLength(2);
      expect(JSON.parse(body.messages[1].content)).toEqual({ targetLanguage: "zh", target: request.text });
      expect(String(init.body)).not.toContain(request.context);
      expect(body.messages[0].content).toContain("entire selected academic passage");
      expect(body.messages[0].content).toContain("Simplified Chinese");
      expect(body.messages[1].content).not.toMatch(/tokens|glosses|sentences/);
      expect(body.messages[0].content).not.toContain('"glosses"');
      return response(translation);
    });
    expect(await translateSelection(request, config, signal(), fetcher)).toBe(translation);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("honors the configured target language for the complete paragraph", async () => {
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      expect(JSON.parse(body.messages[1].content).targetLanguage).toBe("ja");
      expect(body.messages[0].content).toContain('"ja"'); expect(body.messages[0].content).not.toContain("Simplified Chinese");
      return response("岩石は変形する。これはクリープを示唆する。");
    });
    expect(await translateSelection(request, { ...config, targetLanguage: "ja" }, signal(), fetcher)).toContain("岩石");
  });

  it("accepts text content parts and removes a completed leading reasoning block", async () => {
    const fetcher = vi.fn<Fetcher>(async () => response([{ type: "text", text: "<think>internal reasoning</think>\n" }, { type: "text", text: translation }]));
    expect(await translateSelection(request, config, signal(), fetcher)).toBe(translation);
  });

  it.each(["empty", "truncated", "missing", "overlong", "unfinished thinking"])("rejects %s output instead of revealing an incomplete passage", async kind => {
    const content = kind === "empty" ? "  " : kind === "missing" ? null : kind === "overlong" ? "x".repeat(30_001)
      : kind === "unfinished thinking" ? "<think>not an answer" : translation;
    const fetcher = vi.fn<Fetcher>(async () => response(content, kind === "truncated" ? "length" : "stop"));
    await expect(translateSelection(request, config, signal(), fetcher)).rejects.toBeInstanceOf(InvalidReply);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("retries an invalid completion once while preserving the whole original selection", async () => {
    let attempts = 0;
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      expect(JSON.parse(body.messages[1].content).target).toBe(request.text);
      return response(++attempts === 1 ? "" : translation);
    });
    expect(await translateSelection(request, config, signal(), fetcher)).toBe(translation);
    expect(JSON.parse(String(fetcher.mock.calls[1][1].body)).messages).toHaveLength(3);
  });

  it("bounds source and context and rejects cancellation before or after a provider finishes", async () => {
    const fetcher = vi.fn<Fetcher>(async () => response(translation));
    await expect(translateSelection({ text: "x".repeat(6001) }, config, signal(), fetcher)).rejects.toThrow(/6000/);
    expect(fetcher).not.toHaveBeenCalled();
    await translateSelection({ ...request, context: "c".repeat(5000) }, config, signal(), fetcher);
    expect(JSON.parse(JSON.parse(String(fetcher.mock.calls[0][1].body)).messages[1].content).context).toBeUndefined();
    const aborted = new AbortController(); aborted.abort();
    await expect(translateSelection(request, config, aborted.signal, fetcher)).rejects.toThrow(/cancel/i);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const pending = new AbortController();
    const late = vi.fn<Fetcher>(async () => { pending.abort(); return response(translation); });
    await expect(translateSelection(request, config, pending.signal, late)).rejects.toThrow(/cancel/i);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("uses the existing authorization policy without retrying unauthorized requests", async () => {
    const fetcher = vi.fn<Fetcher>(async () => new Response("Unauthorized", { status: 401 }));
    await expect(translateSelection(request, config, signal(), fetcher)).rejects.toThrow(/401/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("provides direct paragraph translation in a translation-only session without a speech configuration", async () => {
    const current = defaultConfig(); current.speechProfiles = []; current.activeSpeechProfileId = "missing";
    Object.assign(current.translationProfiles[0], config);
    const fetcher = vi.fn<Fetcher>(async (_url, init) => {
      const body = JSON.parse(String(init.body)); expect(JSON.parse(body.messages[1].content).target).toBe(request.text);
      return response(translation);
    });
    vi.stubGlobal("fetch", fetcher);
    const services = createProviders(current, { language: "en", translationOnly: true });
    expect(await services.selectionTranslation!(request, signal())).toBe(translation);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
