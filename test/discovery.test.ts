import { describe, expect, it, vi } from "vitest";
import { apiJSON, discoverSpeechModels } from "../src/discovery";
import { newSpeechProfile } from "../src/profiles";

describe("service-specific model discovery", () => {
  it("loads only Fish speech models from its public catalog, without forwarding a user credential", async () => {
    const profile = newSpeechProfile("fish"); profile.key = "do-not-forward";
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.fish.audio/compat/v1/models"); expect(new Headers(init.headers).has("Authorization")).toBe(false);
      return new Response(JSON.stringify({ data: [{ id: "fish-audio/s2.1-pro-free", architecture: { modality: "text->speech" } },
        { id: "fish-audio/transcribe-1", architecture: { modality: "audio->text" } }, { id: "foreign/unknown", architecture: { modality: "text->speech" } }] }));
    });
    expect(await discoverSpeechModels(profile, new AbortController().signal, fetcher)).toEqual(["s2.1-pro-free"]);
  });
  it("uses compatible providers' model endpoints and Index's reported deployed model", async () => {
    const profile = newSpeechProfile("service"); profile.protocol = "openai-speech"; profile.baseUrl = "https://speech.example/v1/audio/speech";
    const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/models") ? { data: [{ id: "tts-custom" }] } : { protocolVersion: 1, model: "index-tts-2" })));
    expect(await discoverSpeechModels(profile, new AbortController().signal, fetcher)).toEqual(["tts-custom"]);
    profile.protocol = "index"; profile.baseUrl = "http://127.0.0.1:7861";
    expect(await discoverSpeechModels(profile, new AbortController().signal, fetcher)).toEqual(["index-tts-2"]);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["https://speech.example/v1/models", "http://127.0.0.1:7861/l4r/v1/capabilities"]);
  });
  it("does not invent Index models when capabilities do not report one", async () => {
    const profile = newSpeechProfile("index"); profile.protocol = "index"; profile.baseUrl = "http://127.0.0.1:7861";
    await expect(discoverSpeechModels(profile, new AbortController().signal,
      async () => new Response('{"protocolVersion":1}'))).rejects.toThrow(/手动/);
  });
  it("omits empty bearer headers while retaining explicit credentials for authenticated APIs", async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      expect(headers.get("Authorization")).toBe(fetcher.mock.calls.length === 1 ? null : "Bearer explicit");
      return new Response("{}");
    });
    await apiJSON("https://example.test/models", "", new AbortController().signal, fetcher);
    await apiJSON("https://example.test/models", "explicit", new AbortController().signal, fetcher);
  });
});
