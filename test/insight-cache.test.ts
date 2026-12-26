import { describe, expect, it, vi } from "vitest";
import { fc, cases } from "./properties";
import { buildDocument } from "../src/document";
import { SharedInsightCache } from "../src/insight-cache";
import type { SentenceInsight, SentenceRef } from "../src/types";

const sentence = (text = "The rock deforms.") => buildDocument({ content: [{ content: [{ text }] }] }, "cache").sentences[0];
const translated: SentenceInsight = { translation: "岩石发生形变。", glosses: [], contextTruncated: false };
const deferred = <T>() => {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const signal = () => new AbortController().signal;

describe("translations shared by selections and listening", () => {
  it("reuses a completed selection translation when listening later requests the same document sentence", async () => {
    const provider = vi.fn(async () => translated), cache = new SharedInsightCache(provider), source = sentence();
    const selected = new AbortController();
    expect(await cache.get(source, selected.signal)).toEqual(translated);
    selected.abort();
    expect(await cache.get(structuredClone(source), signal())).toEqual(translated);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it("deduplicates simultaneous selection and playback requests, keeping each subscriber's progress", async () => {
    const result = deferred<SentenceInsight>(), source = sentence();
    let publish!: (value: SentenceInsight) => void;
    const provider = vi.fn(async (_sentence: SentenceRef, _signal: AbortSignal, _attempts?: 1 | 2, progress?: (value: SentenceInsight) => void) => {
      publish = progress!; return result.promise;
    });
    const cache = new SharedInsightCache(provider), readingProgress = vi.fn(), listeningProgress = vi.fn();
    const reading = cache.get(source, signal(), 1, readingProgress);
    await flush(); publish(translated);
    const listening = cache.get(structuredClone(source), signal(), 2, listeningProgress);
    expect(readingProgress).toHaveBeenCalledWith(translated);
    expect(listeningProgress).toHaveBeenCalledExactlyOnceWith(translated);
    result.resolve(translated);
    expect(await Promise.all([reading, listening])).toEqual([translated, translated]);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0][2]).toBe(1);
  });

  it("keeps listening's request alive when the selected text is dismissed, and removes the dismissed callback", async () => {
    const result = deferred<SentenceInsight>(), source = sentence(), selected = new AbortController();
    let requestSignal!: AbortSignal, publish!: (value: SentenceInsight) => void;
    const cache = new SharedInsightCache(async (_sentence, upstreamSignal, _attempts, progress) => {
      requestSignal = upstreamSignal; publish = progress!; return result.promise;
    });
    const readingProgress = vi.fn(), listeningProgress = vi.fn();
    const reading = cache.get(source, selected.signal, undefined, readingProgress);
    const dismissed = expect(reading).rejects.toThrow(/cancel/i);
    const listening = cache.get(source, signal(), undefined, listeningProgress);
    await flush(); selected.abort(); publish(translated);
    await dismissed;
    expect(requestSignal.aborted).toBe(false);
    expect(readingProgress).not.toHaveBeenCalled();
    expect(listeningProgress).toHaveBeenCalledWith(translated);
    result.resolve(translated); expect(await listening).toEqual(translated);
  });

  it("cancels upstream when the last consumer leaves and never caches an abandoned partial stream", async () => {
    const result = deferred<SentenceInsight>(), source = sentence(), selected = new AbortController();
    let requestSignal!: AbortSignal, publish!: (value: SentenceInsight) => void;
    const provider = vi.fn(async (_sentence: SentenceRef, upstreamSignal: AbortSignal, _attempts?: 1 | 2, progress?: (value: SentenceInsight) => void) => {
      requestSignal = upstreamSignal; publish = progress!; return provider.mock.calls.length === 1 ? result.promise : translated;
    });
    const cache = new SharedInsightCache(provider), reading = cache.get(source, selected.signal);
    const dismissed = expect(reading).rejects.toThrow(/cancel/i);
    await flush(); publish(translated); selected.abort(); await dismissed;
    expect(requestSignal.aborted).toBe(true);
    result.resolve({ ...translated, translation: "旧结果" }); await flush();
    expect(await cache.get(source, signal())).toEqual(translated);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("clear rejects every subscriber, ignores late progress and completion, and allows a fresh request", async () => {
    const first = deferred<SentenceInsight>(), second = deferred<SentenceInsight>(), source = sentence();
    let publish!: (value: SentenceInsight) => void;
    const provider = vi.fn(async (_sentence: SentenceRef, _signal: AbortSignal, _attempts?: 1 | 2, progress?: (value: SentenceInsight) => void) => {
      if (provider.mock.calls.length === 1) publish = progress!;
      return provider.mock.calls.length === 1 ? first.promise : second.promise;
    });
    const cache = new SharedInsightCache(provider), progress = vi.fn();
    const reading = cache.get(source, signal(), undefined, progress), listening = cache.get(source, signal());
    const cancelled = Promise.all([expect(reading).rejects.toThrow(/cancel/i), expect(listening).rejects.toThrow(/cancel/i)]);
    await flush(); cache.clear(); await cancelled;
    const fresh = cache.get(source, signal()); await flush();
    publish(translated); first.resolve({ ...translated, translation: "过期结果" }); await flush();
    expect(progress).not.toHaveBeenCalled();
    second.resolve(translated); expect(await fresh).toEqual(translated);
    expect(await cache.get(source, signal())).toEqual(translated);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("cancels pending work without discarding completed translations", async () => {
    const completed = sentence(), pending = sentence("The sample fractures."), late = deferred<SentenceInsight>();
    let upstream!: AbortSignal;
    const provider = vi.fn(async (source: SentenceRef, requestSignal: AbortSignal) => {
      if (source.text === pending.text) { upstream = requestSignal; return late.promise; }
      return translated;
    });
    const cache = new SharedInsightCache(provider);
    await cache.get(completed, signal());
    const reading = cache.get(pending, signal()), cancelled = expect(reading).rejects.toThrow(/cancel/i);
    await flush(); cache.cancelPending(); await cancelled;
    expect(upstream.aborted).toBe(true);
    late.resolve({ ...translated, translation: "过期译文" }); await flush();
    expect(await cache.get(completed, signal())).toEqual(translated); expect(cache.peek(pending)).toBeUndefined();
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("retries after failure without retaining the failed request or its progress listeners", async () => {
    const provider = vi.fn().mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValue(translated);
    const cache = new SharedInsightCache(provider), source = sentence();
    await expect(cache.get(source, signal())).rejects.toThrow("Unavailable");
    expect(await cache.get(source, signal())).toEqual(translated);
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("isolates translations created with different service configurations", async () => {
    const firstProvider = vi.fn(async () => translated);
    const secondProvider = vi.fn(async () => ({ ...translated, translation: "Rock deforms." }));
    const chinese = new SharedInsightCache(firstProvider), english = new SharedInsightCache(secondProvider), source = sentence();
    expect((await chinese.get(source, signal())).translation).toBe(translated.translation);
    expect((await english.get(source, signal())).translation).toBe("Rock deforms.");
    expect(firstProvider).toHaveBeenCalledTimes(1); expect(secondProvider).toHaveBeenCalledTimes(1);
  });

  it.each(["id", "text", "paragraphText", "paragraphStart", "contextComplete", "tokens"] as const)("does not reuse a sentence when its %s changes", async field => {
    const provider = vi.fn(async () => translated), cache = new SharedInsightCache(provider), source = sentence();
    const changed = structuredClone(source);
    if (field === "tokens") changed.tokens[0].id += "-changed";
    else if (field === "paragraphStart") changed.paragraphStart++;
    else if (field === "contextComplete") changed.contextComplete = !changed.contextComplete;
    else changed[field] += " changed";
    await cache.get(source, signal()); await cache.get(changed, signal());
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("retains at most 128 completed sentences and refreshes recently used translations", async () => {
    const provider = vi.fn(async () => translated), cache = new SharedInsightCache(provider);
    const sources = Array.from({ length: 129 }, (_, index) => sentence(`Sample ${index} deforms.`));
    for (const source of sources.slice(0, 128)) await cache.get(source, signal());
    await cache.get(sources[0], signal()); await cache.get(sources[128], signal());
    await cache.get(sources[0], signal()); expect(provider).toHaveBeenCalledTimes(129);
    await cache.get(sources[1], signal()); expect(provider).toHaveBeenCalledTimes(130);
  });

  it("does not start a request for an already cancelled selection", async () => {
    const provider = vi.fn(async () => translated), cache = new SharedInsightCache(provider), selected = new AbortController();
    selected.abort(); await expect(cache.get(sentence(), selected.signal)).rejects.toThrow(/cancel/i);
    expect(provider).not.toHaveBeenCalled();
  });

  it("removes consumer abort listeners after completion and isolates throwing progress callbacks", async () => {
    const selected = new AbortController(), remove = vi.spyOn(selected.signal, "removeEventListener");
    const result = deferred<SentenceInsight>(), source = sentence();
    let publish!: (value: SentenceInsight) => void;
    const cache = new SharedInsightCache(async (_source, _signal, _attempts, progress) => { publish = progress!; return result.promise; });
    const reading = cache.get(source, selected.signal, undefined, () => { throw new Error("Closed view"); });
    const listeningProgress = vi.fn(), listening = cache.get(source, signal(), undefined, listeningProgress);
    await flush(); expect(() => publish(translated)).not.toThrow();
    expect(listeningProgress).toHaveBeenCalledWith(translated);
    result.resolve(translated); await Promise.all([reading, listening]);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("uses one abort listener when many selected sentences share a consumer lifetime", async () => {
    const selected = new AbortController(), add = vi.spyOn(selected.signal, "addEventListener");
    const result = deferred<SentenceInsight>();
    const cache = new SharedInsightCache(async () => result.promise);
    const requests = Array.from({ length: 20 }, (_, index) => cache.get(sentence(`Sample ${index} deforms.`), selected.signal));
    const cancelled = requests.map(request => expect(request).rejects.toThrow(/cancel/i));
    await flush(); expect(add).toHaveBeenCalledTimes(1);
    selected.abort(); await Promise.all(cancelled); result.resolve(translated); await flush();
  });
});

it("1.5.0/6 — repeated text at different paragraph offsets uses independent translations even for a reused ID", async () => {
  await fc.assert(fc.asyncProperty(fc.nat(40), fc.integer({ min: 1, max: 40 }), async (a, delta) => {
    const source = sentence(), gap = source.text.length + 1;
    source.paragraphText = (source.text + " ").repeat(a + delta + 1).trimEnd();
    const provider = vi.fn(async (s: SentenceRef) => ({ ...translated, translation: String(s.paragraphStart) }));
    const cache = new SharedInsightCache(provider);
    for (const offset of [a, a + delta, a, a + delta]) {
      const result = await cache.get({ ...source, paragraphStart: offset * gap }, signal());
      expect(result.translation).toBe(String(offset * gap));
    }
    expect(provider).toHaveBeenCalledTimes(2);
  }), cases(30));
});
