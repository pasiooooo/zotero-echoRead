// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyze } from "../src/translation";
import { readTranslation } from "../src/chat-events";
import { boundedBytes, HttpError, responseError, withRetry } from "../src/http";
import { buildDocument } from "../src/document";

const sentence = buildDocument({ content: [{ content: [{ text: "Water flows." }] }] }, "stream").sentences[0];
const config = { key: "test", model: "recovery", baseUrl: "https://example.test/v1" };
const text = JSON.stringify({ translation: "水在流动。", glosses: { w0: "水", w1: "流动" } });
const packet = (content: string, finish?: string) => "data: " + JSON.stringify({
  choices: [{ delta: { content }, finish_reason: finish }]
});
const encoder = new TextEncoder();
const bytes = (input: string) => new Response(new ReadableStream({
  start(controller) {
    for (const byte of encoder.encode(input)) controller.enqueue(new Uint8Array([byte]));
    controller.close();
  }
}));
const stalled = (wire: string) => {
  const cancel = vi.fn(() => new Promise<void>(() => {}));
  const body = new ReadableStream({ start(c) { c.enqueue(encoder.encode(wire)); }, cancel });
  return { cancel, response: new Response(body) };
};
afterEach(() => vi.useRealTimers());

describe("translation stream boundaries", () => {
  it.each(["\n", "\r", "\r\n", "\n\n", "\r\n\r\n"])("handles %j framing with UTF-8 split at every byte", async separator => {
    const wire = [": heartbeat", "event: message", packet(text.slice(0, 18)), packet(text.slice(18)), "data: [DONE]"].join(separator);
    const fetcher = vi.fn(async () => bytes(wire));
    const result = await analyze(sentence, config, new AbortController().signal, fetcher);
    expect(result.translation).toBe("水在流动。");
    expect(result.glosses.map(g => g.meaning)).toEqual(["水", "流动"]);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("preserves multiline SSE with CRLF split across chunks", async () => {
    const wire = packet(text).replace('{"choices":', '{\r\ndata: "choices":') + "\r\n\r\ndata: [DONE]\r\n\r\n";
    const result = await readTranslation(bytes(wire), new AbortController().signal, () => {}, () => false);
    expect(result.content).toBe(text);
  });
  it.each(["stop", "DONE", "tail"])("finishes on %s without waiting on a hung cancel or sending a second request", async terminal => {
    vi.useFakeTimers();
    const last = terminal === "stop" ? packet("", "stop") + "\n\n" : terminal === "DONE" ? "data:[DONE]" : ": ping\n\n";
    const { response, cancel } = stalled(packet(text) + "\n\n" + last);
    const fetcher = vi.fn(async () => response);
    const result = analyze(sentence, config, new AbortController().signal, fetcher);
    await vi.advanceTimersByTimeAsync(terminal === "tail" ? 5001 : 0);
    expect(cancel).toHaveBeenCalledOnce();
    expect((await result).glosses).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("recovers a complete sentence from a truncated glossary, never half a word", async () => {
    vi.useFakeTimers();
    const { response } = stalled(packet(text.slice(0, -3)) + "\n\n");
    const fetcher = vi.fn(async () => response);
    const result = analyze(sentence, config, new AbortController().signal, fetcher);
    await vi.advanceTimersByTimeAsync(5001);
    expect((await result).glosses.map(g => g.meaning)).toEqual(["水"]);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("distinguishes cumulative snapshots from repeated words inside normal deltas", async () => {
    const wire = [text.slice(0, 17), text.slice(0, 26), text, text].map(part => packet(part)).join("\n\n");
    const result = await readTranslation(bytes(wire), new AbortController().signal, () => {}, () => false);
    expect(result.content).toBe(text);
    const fragments = ['{"translation":"', "go ", "go ", 'go"}'];
    const plain = fragments.map(part => packet(part)).join("\n");
    const repeated = await readTranslation(bytes(plain), new AbortController().signal, () => {}, () => false);
    expect(repeated.content).toBe(fragments.join(""));
  });
  it("accepts cumulative documents that start with a single brace", async () => {
    const wire = [...text].map((_, i) => packet(text.slice(0, i + 1))).join("\r\n\r\n");
    const result = await readTranslation(bytes(wire), new AbortController().signal, () => {}, () => false);
    expect(result.content).toBe(text);
  });
  it("ignores an incorrect SSE label on a JSON response", async () => {
    const response = new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { headers: { "Content-Type": "text/event-stream" } });
    expect((await analyze(sentence, config, new AbortController().signal, async () => response, 1)).glosses).toHaveLength(2);
  });
  it.each(["event: error\n\ndata: {}\n\n", "data: {invalid}\n\n", 'data: {"error":true}\r\n\r\n'])("fails closed on invalid events before any usable translation", async wire => {
    const fetcher = vi.fn(async () => bytes(wire));
    await expect(analyze(sentence, config, new AbortController().signal, fetcher, 1)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("cancels incomplete streams and clears the tail timer before a later callback", async () => {
    vi.useFakeTimers();
    const controller = new AbortController(), { response, cancel } = stalled(packet(text) + "\n");
    const fetcher = vi.fn(async () => response), progress = vi.fn();
    const pending = analyze(sentence, config, controller.signal, fetcher, 2, progress);
    await vi.advanceTimersByTimeAsync(5); expect(progress).toHaveBeenCalledOnce();
    const check = expect(pending).rejects.toThrow("cancelled");
    controller.abort(); await check; await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledOnce(); expect(cancel).toHaveBeenCalledOnce(); expect(progress).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("bounded service recovery", () => {
  it.each([408, 425, 429, 500, 502, 503, 504])("handles one transient %i with a single retry", async status => {
    vi.useFakeTimers();
    const op = vi.fn().mockRejectedValueOnce(new HttpError(status, 2200)).mockResolvedValue("ok");
    const result = withRetry(op, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(2199); expect(op).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1); expect(await result).toBe("ok"); expect(op).toHaveBeenCalledTimes(2);
  });
  it.each([400, 401, 403, 404, 413, 422, 501, 505, 511])("does not replay a permanent %i", async status => {
    const op = vi.fn(async () => { throw new HttpError(status); });
    await expect(withRetry(op, new AbortController().signal, { delayMs: 0 })).rejects.toMatchObject({ status });
    expect(op).toHaveBeenCalledOnce();
  });
  it("never shortens a server cooldown to the local retry budget", async () => {
    const response = new Response("limited", { status: 429, headers: { "Retry-After": "120" } });
    const op = vi.fn(async () => { throw responseError(response); });
    await expect(withRetry(op, new AbortController().signal)).rejects.toMatchObject({ retryAfter: 120000 });
    expect(op).toHaveBeenCalledOnce();
  });
  it("drops an over-budget body even if cancel never resolves", async () => {
    const { response, cancel } = stalled("abcdef");
    await expect(boundedBytes(response, 4)).rejects.toThrow(/memory/);
    expect(cancel).toHaveBeenCalledOnce();
  });
});
