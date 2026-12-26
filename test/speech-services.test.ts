import { describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { defaultConfig, resolveVoice } from "../src/profiles";
import { discoverModels, discoverVoices } from "../src/discovery";
import { speechProvider } from "../src/speech";
import { realtimeSpeech, pcmWav } from "../src/realtime";

const sentence = buildDocument({ content: [{ content: [{ text: "The rock deforms." }] }] }, "d").sentences[0];
const profile = () => ({ ...defaultConfig().speechProfiles[0], key: "test-only", model: "explicit-model", voices: { en: { voiceId: "a", repeatVoiceIds: [] } } });
const signal = () => new AbortController().signal;
describe("explicit speech protocols", () => {
  it("uses Fish timestamped TTS in low-latency mode for pronunciation without earlier audio context", async () => {
    const p = { ...profile(), protocol: "fish" as const, baseUrl: "https://api.fish.audio", model: "s2.1-pro-free" };
    const fetcher = vi.fn(async () => new Response(`data: ${JSON.stringify({ audio_base64: "AQI=", chunk_seq: 0,
      alignment: { segments: sentence.tokens.map((token, index) => ({ text: token.text, start: index, end: index + 1 })) } })}\n\n`));
    const clip = await speechProvider(p, resolveVoice(p, "en"), fetcher, { selection: true })(sentence, signal());
    const call = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://api.fish.audio/v1/tts/stream/with-timestamp");
    expect(JSON.parse(String(call[1].body))).toMatchObject({ text: sentence.text, reference_id: "a", latency: "low", condition_on_previous_chunks: false });
    expect(new Headers(call[1].headers).get("model")).toBe("s2.1-pro-free");
    expect(clip.timings.map(timing => timing.tokenIds)).toEqual(sentence.tokens.map(token => [token.id])); expect(clip.granularity).toBe("word");
  });
  it("uses the selected free Fish model and fixed voice while retaining partial word alignment", async () => {
    const p = { ...profile(), protocol: "fish" as const, baseUrl: "https://api.fish.audio", model: "s2.1-pro-free" };
    const s = buildDocument({ content: [{ content: [{ text: "At 20 percent strain, rock deforms." }] }] }, "fish").sentences[0];
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("model")).toBe("s2.1-pro-free");
      expect(JSON.parse(String(init.body))).toMatchObject({ text: s.text, reference_id: "a" });
      return new Response(`data: ${JSON.stringify({ audio_base64: "AQI=", chunk_seq: 0, alignment: {
        segments: ["At", "twenty", "percent", "strain", "rock", "deforms"].map((text, i) => ({ text, start: i, end: i + 1 }))
      } })}\n\n`);
    });
    const clip = await speechProvider(p, resolveVoice(p, "en"), fetcher)(s, signal());
    expect(clip.granularity).toBe("word");
    expect(clip.timings.map(t => t.tokenIds)).toEqual(s.tokens.filter(t => t.text !== "20").map(t => [t.id]));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("falls back to plain selection audio when the timestamp endpoint is explicitly unavailable", async () => {
    const p = { ...profile(), protocol: "fish" as const, baseUrl: "https://api.fish.audio" };
    const fetcher = vi.fn(async (url: string, _init: RequestInit) => url.includes("with-timestamp") ? new Response("unsupported endpoint", { status: 404 })
      : new Response(new Uint8Array([1, 2]), { headers: { "Content-Type": "audio/mpeg" } }));
    const clip = await speechProvider(p, resolveVoice(p, "en"), fetcher, { selection: true })(sentence, signal());
    expect(fetcher).toHaveBeenCalledTimes(2); expect(fetcher.mock.calls[1][0]).toBe("https://api.fish.audio/v1/tts");
    expect(clip.timings).toEqual([]); expect(clip.granularity).toBe("none");
  });
  it.each([401, 402, 403])("keeps HTTP %i failures visible without sending a fallback synthesis request", async status => {
    const p = { ...profile(), protocol: "fish" as const, baseUrl: "https://api.fish.audio" };
    const fetcher = vi.fn(async () => new Response("rejected", { status }));
    await expect(speechProvider(p, resolveVoice(p, "en"), fetcher, { selection: true })(sentence, signal())).rejects.toThrow(String(status));
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("discovers models without silently selecting one or following redirects", async () => {
    const fetcher = vi.fn(async (_url: string, _options: RequestInit) => new Response(JSON.stringify({ data: [{ id: "a" }, { id: "a" }, { id: "b" }] })));
    expect(await discoverModels("https://example.test/v1/chat/completions", "key", signal(), fetcher)).toEqual(["a", "b"]);
    expect(fetcher.mock.calls[0][0]).toBe("https://example.test/v1/models");
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe("error");
  });
  it("uses selected Speech model/voice and never fabricates word timings", async () => {
    const p = { ...profile(), protocol: "openai-speech" as const, baseUrl: "https://example.test/v1" };
    const fetcher = vi.fn(async () => new Response(new Uint8Array([1, 2]), { headers: { "Content-Type": "audio/mpeg" } }));
    const clip = await speechProvider(p, resolveVoice(p, "en"), fetcher)(sentence, signal());
    expect(clip.granularity).toBe("none"); expect(clip.timings).toEqual([]);
    const call = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe("https://example.test/v1/audio/speech");
    expect(JSON.parse(call[1].body as string)).toMatchObject({ model: p.model, voice: "a", input: sentence.text, speed: 1 });
  });
  it("refuses a Realtime model in the Speech endpoint before making requests", async () => {
    const p = { ...profile(), protocol: "openai-speech" as const, model: "gpt-realtime-2.1-mini" };
    const fetcher = vi.fn();
    await expect(speechProvider(p, resolveVoice(p, "en"), fetcher)(sentence, signal())).rejects.toThrow(/Realtime/);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not treat the Index bridge's audio as word-aligned", async () => {
    const p = { ...profile(), protocol: "index" as const, baseUrl: "http://127.0.0.1:7861", model: "2.5" };
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      const input = JSON.parse(options.body as string);
      return new Response(new Blob([pcmWav(new Uint8Array(100)) as BlobPart]), { headers: { "Content-Type": "audio/wav",
        "X-L4R-Identity": encodeURIComponent(JSON.stringify({ ...input, voiceVersion: "" })) } });
    });
    const clip = await speechProvider(p, resolveVoice(p, "en"), fetcher)(sentence, signal());
    expect(clip.timings).toEqual([]); expect(clip.granularity).toBe("none");
    expect(fetcher.mock.calls[0][0]).toContain("/l4r/v1/synthesize");
  });
  it("retains language metadata in discovered voices", async () => {
    const p = { ...profile(), protocol: "index" as const, baseUrl: "http://localhost:7861" };
    const result = await discoverVoices(p, signal(), async () => new Response(JSON.stringify({ protocolVersion: 1, voices: [{ id: "a", name: "Alice", languages: ["EN"], version: "rev1" }] })));
    expect(result.voices[0].languages).toEqual(["en"]);
    expect(result.voices[0].version).toBe("rev1");
  });
});

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: any[] = [];
  closed = false;
  constructor(private transcript: string) { queueMicrotask(() => this.emit({ type: "session.created" })); }
  emit(event: any) { this.onmessage?.({ data: JSON.stringify(event) }); }
  close() { this.closed = true; }
  send(data: string) {
    const event = JSON.parse(data); this.sent.push(event);
    queueMicrotask(() => {
      if (event.type === "session.update") this.emit({ type: "session.updated" });
      if (event.type === "response.create") {
        this.emit({ type: "response.output_audio.delta", delta: btoa("\0\0\0\0") });
        this.emit({ type: "response.output_audio_transcript.done", transcript: this.transcript });
        this.emit({ type: "response.done", response: { status: "completed" } });
      }
    });
  }
}
describe("Realtime collection uses the audio clock, not event timing", () => {
  it("collects PCM as WAV and uses only a short-lived token in WebSocket auth", async () => {
    const p = { ...profile(), protocol: "openai-realtime" as const, baseUrl: "https://api.openai.com/v1" };
    let socket!: FakeSocket; let protocols: string[] = [];
    const result = await realtimeSpeech(sentence, p, resolveVoice(p, "en"), signal(),
      async () => new Response('{"value":"ephemeral-test-token"}'), (_url, auth) => { protocols = auth; return socket = new FakeSocket(sentence.text); });
    expect(result.audio.type).toBe("audio/wav"); expect(result.timings).toEqual([]);
    expect(protocols.join(" ")).toContain("ephemeral-test-token"); expect(protocols.join(" ")).not.toContain(p.key);
    expect(socket.closed).toBe(true);
    expect(socket.sent.find(e => e.type === "response.create").response.conversation).toBe("none");
  });
  it("rejects paraphrased transcripts rather than playing the wrong sentence", async () => {
    const p = profile();
    await expect(realtimeSpeech(sentence, p, resolveVoice(p, "en"), signal(), async () => new Response('{"value":"ephemeral"}'),
      () => new FakeSocket("Here is a summary."))).rejects.toThrow(/原句|transcript/);
  });
});
