import { fc, cases } from "./properties";
import { describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { Engine, type AudioOutput, type Providers } from "../src/engine";
import type { SelectionAnalysis, SelectionAnalysisRequest } from "../src/selection-analysis";
import type { SelectionFragment, TextSelection } from "../src/selection-model";
import { SelectionService } from "../src/selection-service";
import type { SentenceInsight, SentenceRef, SpeechClip } from "../src/types";

const translated: SentenceInsight = { translation: "岩石发生形变。", glosses: [], contextTruncated: false };
const analyzed: SelectionAnalysis = { summary: "描述岩石的行为", blocks: [{ text: "The rock", role: "主语", meaning: "岩石" }] };
const document = (text = "The rock deforms.") => buildDocument({ content: [{ content: [{ text }] }] }, "doc");
const full = (sentence: SentenceRef): SelectionFragment => ({ sentence, start: 0, end: sentence.text.length });
const select = (sentence: SentenceRef, text = sentence.text, kind: TextSelection["kind"] = "sentence"): TextSelection => {
  const start = sentence.text.indexOf(text);
  if (start < 0) throw new Error("Invalid test selection");
  return { text, kind, fragments: [{ sentence, start, end: start + text.length }] };
};
const signal = () => new AbortController().signal;
const deferred = <T>() => {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const providers = (insight: Providers["insight"] = async () => translated, analysis?: Providers["selectionAnalysis"], paragraph?: Providers["selectionTranslation"]): Providers => ({
  insight, speech: vi.fn(async () => ({ audio: new Blob(["audio"]), timings: [] })), selectionAnalysis: analysis, selectionTranslation: paragraph
});
class Output implements AudioOutput {
  currentTime = 0; ended = () => {}; error = (_message: string) => {};
  load(_clip: SpeechClip) {} async play() {} pause() {} stop() {} setRate(_rate: number) {}
}

describe("selection translation shares the listening cache", () => {
  it("translates without speech and gives later playback the exact cached document sentence", async () => {
    const model = document(), source = model.sentences[0], insight = vi.fn(async () => translated);
    const services = providers(insight), service = new SelectionService(services);
    expect(await service.translate(select(source, "The rock deforms"), signal())).toBe(translated.translation);
    expect(services.speech).not.toHaveBeenCalled();
    expect(insight.mock.calls).toHaveLength(1);
    const engine = new Engine(new Output(), service.wrap(services));
    await engine.start(model, 0);
    expect(engine.state.status).toBe("playing"); expect(engine.state.insight).toEqual(translated);
    expect(insight).toHaveBeenCalledTimes(1); expect(services.speech).toHaveBeenCalledTimes(1);
    engine.stop(); service.clear();
  });

  it.each(["word", "phrase"])("uses an exact cached %s glossary entry without another request", async kind => {
    const source = document("The pressure solution controls creep.").sentences[0];
    const text = kind === "word" ? "solution" : "pressure solution";
    const ids = kind === "word" ? [source.tokens[2].id] : source.tokens.slice(1, 3).map(token => token.id);
    const insight = vi.fn(async () => ({ ...translated, glosses: [{ tokenIds: ids, meaning: "压溶作用" }] }));
    const services = providers(insight), service = new SelectionService(services);
    await service.wrap(services).insight(source, signal());
    expect(await service.translate(select(source, text, "word"), signal())).toBe("压溶作用");
    expect(insight).toHaveBeenCalledTimes(1); expect(services.speech).not.toHaveBeenCalled();
  });

  it("does not reuse a whole paragraph cached as a single token's gloss", async () => {
    const source = document("We measured pressure.").sentences[0];
    const insight = vi.fn(async (s: SentenceRef) => s === source
      ? { ...translated, glosses: [{ tokenIds: [source.tokens[2].id], meaning: "先记录装置的初始读数。我们研究水压变化对水管的影响。" }] }
      : { ...translated, translation: "压力" });
    const service = new SelectionService(providers(insight));
    await service.translate(select(source), signal());
    expect(await service.translate(select(source, "pressure", "word"), signal())).toBe("压力");
    expect(insight).toHaveBeenCalledTimes(2);
  });

  it("does not borrow a wider phrase's meaning for a single word or a partial token", async () => {
    const source = document("The pressure solution controls creep.").sentences[0];
    const insight = vi.fn(async (sentence: SentenceRef) => sentence.id === source.id
      ? { ...translated, glosses: [{ tokenIds: source.tokens.slice(1, 3).map(token => token.id), meaning: "压溶作用" }] }
      : { ...translated, translation: `片段：${sentence.text}` });
    const services = providers(insight), service = new SelectionService(services);
    await service.wrap(services).insight(source, signal());
    expect(await service.translate(select(source, "solution", "word"), signal())).toBe("片段：solution");
    expect(await service.translate(select(source, "press", "word"), signal())).toBe("片段：press");
    expect(insight).toHaveBeenCalledTimes(3);
  });

  it("translates a cold word exactly while warming its entire original sentence", async () => {
    const source = document().sentences[0], calls: SentenceRef[] = [];
    const insight = vi.fn(async (sentence: SentenceRef) => {
      calls.push(sentence); return { ...translated, translation: sentence.text === "rock" ? "岩石" : "完整句子" };
    });
    const services = providers(insight), service = new SelectionService(services);
    expect(await service.translate(select(source, "rock", "word"), signal())).toBe("岩石");
    await flush(); expect(calls.map(sentence => sentence.text)).toEqual(["rock", source.text]);
    expect(calls.find(sentence => sentence.id === source.id)).toBe(source);
    expect((await service.wrap(services).insight(source, signal())).translation).toBe("完整句子");
    expect(insight).toHaveBeenCalledTimes(2); expect(services.speech).not.toHaveBeenCalled();
  });

  it("keeps a partial translation usable when the original sentence warmer fails", async () => {
    const source = document().sentences[0];
    const insight = vi.fn(async (sentence: SentenceRef) => {
      if (sentence.id === source.id) throw new Error("Warmer failed");
      return { ...translated, translation: "岩石" };
    });
    const service = new SelectionService(providers(insight));
    expect(await service.translate(select(source, "rock", "word"), signal())).toBe("岩石");
    await flush(); expect(insight).toHaveBeenCalledTimes(2);
  });

  it("finishes warming after a quick word lookup is closed so later playback uses the completed result", async () => {
    const source = document().sentences[0], warm = deferred<SentenceInsight>(), selected = new AbortController();
    let upstream!: AbortSignal;
    const insight = vi.fn(async (sentence: SentenceRef, requestSignal: AbortSignal) => {
      if (sentence.id === source.id) { upstream = requestSignal; return warm.promise; }
      return { ...translated, translation: "岩石" };
    });
    const services = providers(insight), service = new SelectionService(services);
    expect(await service.translate(select(source, "rock", "word"), selected.signal)).toBe("岩石");
    selected.abort(); expect(upstream.aborted).toBe(false);
    warm.resolve(translated); await flush();
    expect(await service.wrap(services).insight(source, signal(), 2)).toEqual(translated);
    expect(insight).toHaveBeenCalledTimes(2); service.clear();
  });

  it("keeps a full sentence's glossary warming after its streamed translation popup is dismissed", async () => {
    const source = document().sentences[0], warm = deferred<SentenceInsight>(), selected = new AbortController();
    let upstream!: AbortSignal;
    const insight = vi.fn(async (_sentence: SentenceRef, requestSignal: AbortSignal, _attempts?: 1 | 2, progress?: (value: SentenceInsight) => void) => {
      upstream = requestSignal; progress?.(translated); return warm.promise;
    });
    const services = providers(insight), service = new SelectionService(services), progress = vi.fn();
    const reading = service.translate(select(source), selected.signal, progress);
    const dismissed = expect(reading).rejects.toThrow(/cancel/i);
    await flush(); expect(progress).toHaveBeenCalledWith(translated.translation);
    selected.abort(); await dismissed; expect(upstream.aborted).toBe(false);
    const complete = { ...translated, glosses: [{ tokenIds: [source.tokens[1].id], meaning: "岩石" }] };
    warm.resolve(complete); await flush();
    expect(await service.wrap(services).insight(source, signal(), 2)).toEqual(complete);
    expect(insight).toHaveBeenCalledTimes(1); service.clear();
  });

  it("clear cancels service-owned warming even after the popup has already closed", async () => {
    const source = document().sentences[0], warm = deferred<SentenceInsight>(), selected = new AbortController();
    let upstream!: AbortSignal, originalCalls = 0;
    const insight = vi.fn(async (sentence: SentenceRef, requestSignal: AbortSignal) => {
      if (sentence.id !== source.id) return { ...translated, translation: "岩石" };
      upstream = requestSignal; return ++originalCalls === 1 ? warm.promise : translated;
    });
    const services = providers(insight), service = new SelectionService(services);
    await service.translate(select(source, "rock", "word"), selected.signal); selected.abort();
    service.clear(); expect(upstream.aborted).toBe(true);
    warm.resolve({ ...translated, translation: "过期译文" }); await flush();
    expect(await service.wrap(services).insight(source, signal(), 2)).toEqual(translated);
    expect(originalCalls).toBe(2); service.clear();
  });

  it("bounds service-owned background work after a large paragraph translation is shown and closed", async () => {
    const model = document(Array.from({ length: 20 }, (_, index) => `Sample number ${index} deforms.`).join(" "));
    const warm = deferred<SentenceInsight>(), selected = new AbortController(), insight = vi.fn(async () => warm.promise);
    const service = new SelectionService(providers(insight, undefined, async () => "整段译文"), 8);
    expect(await service.translate({ text: model.sentences.map(sentence => sentence.text).join(" "), kind: "paragraph", fragments: model.sentences.map(full) }, selected.signal)).toBe("整段译文");
    selected.abort(); await flush();
    warm.resolve(translated); await flush();
    expect(insight).toHaveBeenCalledTimes(16); service.clear();
  });

  it("prioritizes a cold partial selection over warming when concurrency is one", async () => {
    const source = document().sentences[0], fragment = deferred<SentenceInsight>(), calls: SentenceRef[] = [];
    const service = new SelectionService(providers(async sentence => {
      calls.push(sentence); return sentence.id === source.id ? translated : fragment.promise;
    }), 1);
    const reading = service.translate(select(source, "rock", "word"), signal());
    await flush(); expect(calls.map(sentence => sentence.text)).toEqual(["rock"]);
    fragment.resolve({ ...translated, translation: "岩石" }); expect(await reading).toBe("岩石");
    await flush(); expect(calls[1]).toBe(source);
  });

  it("translates a whole paragraph directly while a previous sentence warmer occupies the only sentence slot", async () => {
    const [first, second] = document("The rock deforms. The sample fractures.").sentences;
    const warm = deferred<SentenceInsight>(), paragraph = deferred<string>(), calls: SentenceRef[] = [];
    const direct = vi.fn(async () => paragraph.promise), progress = vi.fn();
    const service = new SelectionService(providers(async sentence => {
      calls.push(sentence); return sentence.id === first.id ? warm.promise : translated;
    }, undefined, direct), 1);
    await service.translate(select(first, "rock", "word"), signal()); await flush();
    const reading = service.translate({ text: `rock deforms. ${second.text}`, kind: "paragraph", fragments: [
      { sentence: first, start: 4, end: first.text.length }, full(second)
    ] }, signal(), progress);
    try {
      await flush(); expect(direct).toHaveBeenCalledTimes(1); expect(progress).not.toHaveBeenCalled();
      paragraph.resolve("整段译文"); expect(await reading).toBe("整段译文");
      expect(progress).toHaveBeenCalledExactlyOnceWith("整段译文");
      expect(calls.map(sentence => sentence.text)).toEqual(["rock", first.text]);
    } finally { service.clear(); warm.resolve(translated); }
  });

  it("promotes playback of an existing queued warm sentence ahead of other speculative warmers", async () => {
    const model = document("The rock deforms. The sample fractures. The model works.");
    const [first, second, third] = model.sentences;
    const warm = deferred<SentenceInsight>(), calls: SentenceRef[] = [];
    const services = providers(async sentence => {
      calls.push(sentence);
      return sentence.id === first.id ? warm.promise : translated;
    }, undefined, async () => "整段译文");
    const service = new SelectionService(services, 1);
    await service.translate({ text: model.sentences.map(sentence => sentence.text).join(" "), kind: "paragraph", fragments: model.sentences.map(full) }, signal());
    await flush(); const playback = service.wrap(services).insight(third, signal(), 2);
    warm.resolve(translated); await playback; await flush();
    expect(calls.map(sentence => sentence.text)).toEqual([first.text, third.text, second.text]);
    service.clear();
  });

  it("translates the exact selected paragraph together and subsequently warms canonical sentence identities", async () => {
    const model = document("The rock deforms. The sample fractures. The model works.");
    const [first, middle, last] = model.sentences;
    const selection: TextSelection = { text: "rock deforms. The sample fractures. The model", kind: "paragraph", fragments: [
      { sentence: first, start: 4, end: first.text.length }, full(middle), { sentence: last, start: 0, end: 9 }
    ] };
    const calls: SentenceRef[] = [], insight = vi.fn(async (sentence: SentenceRef) => {
      calls.push(sentence); return { ...translated, translation: `译(${sentence.text})` };
    });
    const direct = vi.fn(async () => "整段连贯译文"), services = providers(insight, undefined, direct), service = new SelectionService(services, 2);
    expect(await service.translate(selection, signal())).toBe("整段连贯译文");
    expect(direct).toHaveBeenCalledWith(expect.objectContaining({ text: selection.text }), expect.any(AbortSignal));
    await flush();
    for (const source of model.sentences) {
      expect(calls.find(sentence => sentence.id === source.id)).toBe(source);
      await service.wrap(services).insight(source, signal());
    }
    expect(insight).toHaveBeenCalledTimes(3);
  });

  it("limits all sentence requests to the configured concurrency", async () => {
    const model = document(Array.from({ length: 12 }, (_, index) => `Result number ${index} is stable.`).join(" "));
    const gate = deferred<void>(); let active = 0, maximum = 0;
    const insight = vi.fn(async () => {
      active++; maximum = Math.max(maximum, active); await gate.promise; active--; return translated;
    });
    const service = new SelectionService(providers(insight, undefined, async () => "整段译文"), 2);
    expect(await service.translate({ text: model.sentences.map(s => s.text).join(" "), kind: "paragraph", fragments: model.sentences.map(full) }, signal())).toBe("整段译文");
    await flush(); expect(insight).toHaveBeenCalledTimes(2);
    gate.resolve(); await flush(); expect(maximum).toBe(2); expect(insight).toHaveBeenCalledTimes(12);
  });

  it("preserves playback's shared request when the selection is cancelled", async () => {
    const result = deferred<SentenceInsight>(), source = document().sentences[0], selected = new AbortController();
    let upstream!: AbortSignal;
    const services = providers(async (_sentence, requestSignal) => { upstream = requestSignal; return result.promise; });
    const service = new SelectionService(services), progress = vi.fn();
    const reading = service.translate(select(source), selected.signal, progress);
    const cancelled = expect(reading).rejects.toThrow(/cancel/i);
    const playback = service.wrap(services).insight(source, signal());
    await flush(); selected.abort(); await cancelled;
    expect(upstream.aborted).toBe(false); expect(progress).not.toHaveBeenCalled();
    result.resolve(translated); expect(await playback).toEqual(translated);
  });

  it("turns selection off without cancelling an Engine subscriber to the same streamed sentence", async () => {
    const model = document(), source = model.sentences[0], result = deferred<SentenceInsight>(), selected = new AbortController();
    let upstream!: AbortSignal;
    const insight = vi.fn(async (_source: SentenceRef, requestSignal: AbortSignal, _attempts?: 1 | 2, progress?: (value: SentenceInsight) => void) => {
      upstream = requestSignal; progress?.(translated); return result.promise;
    });
    const services = providers(insight), service = new SelectionService(services);
    const reading = service.translate(select(source), selected.signal), dismissed = expect(reading).rejects.toThrow(/cancel/i);
    await flush(); const engine = new Engine(new Output(), service.wrap(services));
    await engine.start(model, 0); selected.abort(); service.cancelSelection(); await dismissed;
    expect(upstream.aborted).toBe(false); expect(engine.state.status).toBe("playing"); expect(engine.state.insight).toEqual(translated);
    const completed = { ...translated, glosses: [{ tokenIds: [source.tokens[1].id], meaning: "岩石" }] };
    result.resolve(completed); await flush(); expect(engine.state.insight).toEqual(completed);
    expect(insight).toHaveBeenCalledTimes(1); engine.stop(); service.clear();
  });

  it("clear cancels the selection and prevents ignored late provider results from becoming reusable", async () => {
    const result = deferred<SentenceInsight>(), source = document().sentences[0];
    const insight = vi.fn(async () => insight.mock.calls.length === 1 ? result.promise : translated);
    const services = providers(insight), service = new SelectionService(services), progress = vi.fn();
    const reading = service.translate(select(source), signal(), progress);
    const cancelled = expect(reading).rejects.toThrow(/cancel/i);
    await flush(); service.clear(); await cancelled;
    result.resolve({ ...translated, translation: "过期译文" }); await flush();
    expect(progress).not.toHaveBeenCalled();
    expect(await service.translate(select(source), signal())).toBe(translated.translation);
    expect(insight).toHaveBeenCalledTimes(2);
  });

  it("falls back to a synthetic selection model when native mapping has no source fragments", async () => {
    const insight = vi.fn(async (sentence: SentenceRef) => ({ ...translated, translation: `译(${sentence.text})` }));
    const service = new SelectionService(providers(insight));
    expect(await service.translate({ text: "A rock deforms.", kind: "sentence", fragments: [] }, signal()))
      .toBe("译(A rock deforms.)");
    expect(insight).toHaveBeenCalledTimes(1);
  });

  it("rejects overlong text and invalid concurrency before making requests", async () => {
    const insight = vi.fn(async () => translated), services = providers(insight), service = new SelectionService(services);
    await expect(service.translate({ text: "x".repeat(6001), kind: "word", fragments: [] }, signal())).rejects.toThrow(/6000/);
    for (const concurrency of [0, 9, 1.5]) expect(() => new SelectionService(services, concurrency)).toThrow(/1–8/);
    expect(insight).not.toHaveBeenCalled();
  });
});

describe("paragraphs are translated together before sentence-cache warming", () => {
  const selection = (): TextSelection => {
    const model = document("The rock deforms. This suggests creep.");
    return { text: model.sentences.map(sentence => sentence.text).join(" "), kind: "paragraph", fragments: model.sentences.map(full) };
  };

  it("runs direct translation and analysis concurrently and reveals one complete paragraph before warming", async () => {
    const target = selection(), text = deferred<string>(), structure = deferred<SelectionAnalysis>();
    const direct = vi.fn(async () => text.promise), analysis = vi.fn(async () => structure.promise), insight = vi.fn(async () => translated);
    const services = providers(insight, analysis, direct), service = new SelectionService(services), progress = vi.fn();
    const reading = service.translate(target, signal(), progress), analyzing = service.analyze(target, signal());
    await flush(); expect(direct).toHaveBeenCalledTimes(1); expect(analysis).toHaveBeenCalledTimes(1);
    expect(insight).not.toHaveBeenCalled(); expect(progress).not.toHaveBeenCalled();
    structure.resolve(analyzed); expect(await analyzing).toEqual(analyzed); expect(progress).not.toHaveBeenCalled();
    text.resolve("岩石发生形变。这提示存在蠕变。");
    expect(await reading).toBe("岩石发生形变。这提示存在蠕变。");
    expect(progress).toHaveBeenCalledExactlyOnceWith("岩石发生形变。这提示存在蠕变。");
    await flush(); expect(insight).toHaveBeenCalledTimes(target.fragments.length); expect(services.speech).not.toHaveBeenCalled();
    service.clear();
  });

  it("uses the whole-selection cache on reselecting rather than assembling existing sentence translations", async () => {
    const target = selection(), direct = vi.fn(async () => "整段连贯译文"), insight = vi.fn(async () => translated);
    const services = providers(insight, undefined, direct), service = new SelectionService(services);
    for (const fragment of target.fragments) await service.wrap(services).insight(fragment.sentence, signal());
    expect(await service.translate(target, signal())).toBe("整段连贯译文");
    expect(await service.translate(structuredClone(target), signal())).toBe("整段连贯译文");
    expect(direct).toHaveBeenCalledTimes(1); expect(insight).toHaveBeenCalledTimes(2); service.clear();
  });

  it("keeps paragraph selection available with listening translation disabled and shares warm sentences when listening enables it", async () => {
    const target = selection(), model = { sentences: target.fragments.map(fragment => fragment.sentence) };
    const direct = vi.fn(async () => "完整译文"), insight = vi.fn(async () => translated);
    const services = providers(insight, undefined, direct), service = new SelectionService(services);
    const engine = new Engine(new Output(), service.wrap(services), { translationEnabled: false });
    await engine.start(model, 0); expect(insight).not.toHaveBeenCalled();
    expect(await service.translate(target, signal())).toBe("完整译文"); await flush();
    expect(insight).toHaveBeenCalledTimes(2); expect(engine.state.insight).toBeUndefined();
    engine.setTranslationEnabled(true); await flush(); expect(engine.state.insight).toEqual(translated);
    expect(insight).toHaveBeenCalledTimes(2); expect(direct).toHaveBeenCalledTimes(1); engine.stop(); service.clear();
  });

  it("deduplicates whole-paragraph requests and isolates each popup's cancellation", async () => {
    const target = selection(), result = deferred<string>(), first = new AbortController();
    let upstream!: AbortSignal;
    const direct = vi.fn(async (_request, requestSignal: AbortSignal) => { upstream = requestSignal; return result.promise; });
    const insight = vi.fn(async () => translated), service = new SelectionService(providers(insight, undefined, direct));
    const firstProgress = vi.fn(), secondProgress = vi.fn();
    const reading = service.translate(target, first.signal, firstProgress), dismissed = expect(reading).rejects.toThrow(/cancel/i);
    const remaining = service.translate(target, signal(), secondProgress);
    await flush(); first.abort(); await dismissed; expect(upstream.aborted).toBe(false); expect(insight).not.toHaveBeenCalled();
    result.resolve("完整译文"); expect(await remaining).toBe("完整译文");
    expect(firstProgress).not.toHaveBeenCalled(); expect(secondProgress).toHaveBeenCalledExactlyOnceWith("完整译文");
    expect(direct).toHaveBeenCalledTimes(1); service.clear();
  });

  it.each(["abort", "cancelSelection", "cancelPending", "clear"] as const)("prevents late display, cache writes and warming after %s", async operation => {
    const target = selection(), late = deferred<string>(), selected = new AbortController();
    let upstream!: AbortSignal;
    const direct = vi.fn(async (_request, requestSignal: AbortSignal) => {
      upstream = requestSignal; return direct.mock.calls.length === 1 ? late.promise : "新译文";
    });
    const insight = vi.fn(async () => translated), service = new SelectionService(providers(insight, undefined, direct)), progress = vi.fn();
    const reading = service.translate(target, selected.signal, progress), cancelled = expect(reading).rejects.toThrow(/cancel/i);
    await flush(); if (operation === "abort") selected.abort(); else service[operation]();
    await cancelled; expect(upstream.aborted).toBe(true);
    late.resolve("过期译文"); await flush(); expect(progress).not.toHaveBeenCalled(); expect(insight).not.toHaveBeenCalled();
    expect(await service.translate(target, signal())).toBe("新译文"); expect(direct).toHaveBeenCalledTimes(2); service.clear();
  });

  it("retains completed whole translations across explicit cancellation and clears them on configuration reset", async () => {
    const target = selection(), direct = vi.fn(async () => "完整译文"), insight = vi.fn(async () => translated);
    const service = new SelectionService(providers(insight, undefined, direct));
    await service.translate(target, signal()); await flush(); service.cancelPending();
    expect(await service.translate(target, signal())).toBe("完整译文");
    service.cancelSelection(); expect(await service.translate(target, signal())).toBe("完整译文");
    expect(direct).toHaveBeenCalledTimes(1);
    service.clear(); expect(await service.translate(target, signal())).toBe("完整译文"); expect(direct).toHaveBeenCalledTimes(2); service.clear();
  });

  it("does not block paragraph translation or retain its failure when analysis or background warming fails", async () => {
    const target = selection(), direct = vi.fn().mockRejectedValueOnce(new Error("Paragraph unavailable")).mockResolvedValue("完整译文");
    const insight = vi.fn(async () => { throw new Error("Warm unavailable"); });
    const analysis = vi.fn(async () => { throw new Error("Analysis unavailable"); });
    const service = new SelectionService(providers(insight, analysis, direct));
    await expect(service.translate(target, signal())).rejects.toThrow("Paragraph unavailable"); expect(insight).not.toHaveBeenCalled();
    const analyzing = expect(service.analyze(target, signal())).rejects.toThrow("Analysis unavailable");
    expect(await service.translate(target, signal())).toBe("完整译文"); await analyzing; await flush();
    expect(await service.translate(target, signal())).toBe("完整译文"); expect(direct).toHaveBeenCalledTimes(2); service.clear();
  });

  it("translates unmapped paragraphs directly without inventing source sentences to warm", async () => {
    const direct = vi.fn(async () => "完整译文"), insight = vi.fn(async () => translated);
    const service = new SelectionService(providers(insight, undefined, direct));
    expect(await service.translate({ text: "The rock deforms. This suggests creep.", kind: "paragraph", fragments: [] }, signal())).toBe("完整译文");
    expect(direct).toHaveBeenCalledTimes(1); expect(insight).not.toHaveBeenCalled();
  });

  it("reports an unsupported whole-paragraph provider without falling back to sentence-by-sentence display", async () => {
    const insight = vi.fn(async () => translated), service = new SelectionService(providers(insight)), progress = vi.fn();
    await expect(service.translate(selection(), signal(), progress)).rejects.toThrow(/整段/);
    expect(insight).not.toHaveBeenCalled(); expect(progress).not.toHaveBeenCalled();
  });

  it("bounds whole-selection history to 64 entries and scopes it to the service configuration", async () => {
    const direct = vi.fn(async () => "完整译文"), services = providers(undefined, undefined, direct), first = new SelectionService(services);
    const targets = Array.from({ length: 65 }, (_, index): TextSelection => ({ text: `Sample ${index} deforms. This suggests creep.`, kind: "paragraph", fragments: [] }));
    for (const target of targets.slice(0, 64)) await first.translate(target, signal());
    await first.translate(targets[0], signal()); await first.translate(targets[64], signal());
    await first.translate(targets[0], signal()); expect(direct).toHaveBeenCalledTimes(65);
    await first.translate(targets[1], signal()); expect(direct).toHaveBeenCalledTimes(66);
    await new SelectionService(services).translate(targets[0], signal()); expect(direct).toHaveBeenCalledTimes(67);
  });
});

describe("selection structure analysis remains independent of translation", () => {
  it("analyzes only enclosed whole sentences while translating the entire partial-edge paragraph", async () => {
    const model = document("First sentence ends. Middle sentence is complete. Last sentence begins here.");
    const fragments = model.sentences.map((sentence, index) => ({ sentence, start: index === 0 ? 6 : 0, end: index === 2 ? 13 : sentence.text.length }));
    const selection: TextSelection = { text: fragments.map(f => f.sentence.text.slice(f.start, f.end)).join(" "), kind: "paragraph", fragments };
    const analysis = vi.fn(async () => analyzed), direct = vi.fn(async () => "完整选区译文");
    const service = new SelectionService(providers(undefined, analysis, direct));
    expect(await service.analyze(selection, signal())).toMatchObject({ skippedFragments: 2 });
    expect(analysis).toHaveBeenCalledWith(expect.objectContaining({ text: model.sentences[1].text, sentences: [model.sentences[1].text] }), expect.any(AbortSignal));
    await service.translate(selection, signal()); expect(direct).toHaveBeenCalledWith(expect.objectContaining({ text: selection.text }), expect.any(AbortSignal));
    service.clear();
  });
  it("skips analysis for a half sentence without calling the model or failing translation", async () => {
    const source = document().sentences[0], analysis = vi.fn(async () => analyzed), service = new SelectionService(providers(undefined, analysis));
    const selection = select(source, "rock deforms.");
    expect(await service.analyze(selection, signal())).toMatchObject({ blocks: [], unavailable: expect.stringContaining("没有完整句子") });
    expect(analysis).not.toHaveBeenCalled(); expect(await service.translate(selection, signal())).toBe(translated.translation); service.clear();
  });
  it("keeps translation reusable when structure analysis fails, and retries the failed analysis", async () => {
    const source = document().sentences[0], insight = vi.fn(async () => translated);
    const analysis = vi.fn().mockRejectedValueOnce(new Error("Analysis unavailable")).mockResolvedValue(analyzed);
    const services = providers(insight, analysis), service = new SelectionService(services), selection = select(source);
    await expect(service.analyze(selection, signal())).rejects.toThrow("Analysis unavailable");
    expect(await service.translate(selection, signal())).toBe(translated.translation);
    expect(await service.analyze(selection, signal())).toEqual(analyzed);
    expect(await service.analyze(selection, signal())).toEqual(analyzed);
    expect(await service.translate(selection, signal())).toBe(translated.translation);
    expect(insight).toHaveBeenCalledTimes(1); expect(analysis).toHaveBeenCalledTimes(2); expect(services.speech).not.toHaveBeenCalled();
  });

  it("explicit cancellation stops pending translation, warmers and analysis while retaining completed caches", async () => {
    const completed = document().sentences[0], pending = document("The sample fractures.").sentences[0];
    const lateTranslation = deferred<SentenceInsight>(), lateAnalysis = deferred<SelectionAnalysis>();
    let translationSignal!: AbortSignal, analysisSignal!: AbortSignal;
    const insight = vi.fn(async (source: SentenceRef, requestSignal: AbortSignal) => {
      if (source.text === pending.text) { translationSignal = requestSignal; return lateTranslation.promise; }
      return translated;
    });
    const analysis = vi.fn(async (request: SelectionAnalysisRequest, requestSignal: AbortSignal) => {
      if (request.text === pending.text) { analysisSignal = requestSignal; return lateAnalysis.promise; }
      return analyzed;
    });
    const services = providers(insight, analysis), service = new SelectionService(services);
    await service.translate(select(completed), signal()); await service.analyze(select(completed), signal());
    const reading = service.translate(select(pending), signal()), structure = service.analyze(select(pending), signal());
    const cancelled = Promise.all([expect(reading).rejects.toThrow(/cancel/i), expect(structure).rejects.toThrow(/cancel/i)]);
    await flush(); service.cancelPending(); await cancelled;
    expect(translationSignal.aborted).toBe(true); expect(analysisSignal.aborted).toBe(true);
    lateTranslation.resolve({ ...translated, translation: "过期译文" }); lateAnalysis.resolve({ ...analyzed, summary: "过期分析" }); await flush();
    expect(await service.translate(select(completed), signal())).toBe(translated.translation);
    expect(await service.wrap(services).insight(completed, signal(), 2)).toEqual(translated);
    expect(await service.analyze(select(completed), signal())).toEqual(analyzed);
    expect(insight).toHaveBeenCalledTimes(2); expect(analysis).toHaveBeenCalledTimes(2); service.clear();
  });

  it("centers bounded parent context on the selected sentence, and distinguishes context and kind in its cache", async () => {
    const model = document(`${"Background words describe the setting ".repeat(160)}. The rock deforms.`);
    const source = model.sentences.at(-1)!;
    const requests: SelectionAnalysisRequest[] = [];
    const analysis = vi.fn(async (request: SelectionAnalysisRequest) => { requests.push(request); return analyzed; });
    const service = new SelectionService(providers(undefined, analysis)), selection = select(source);
    await service.analyze(selection, signal()); await service.analyze(selection, signal());
    expect(requests[0].context?.length).toBeLessThanOrEqual(2000); expect(requests[0].context).toContain(source.text);
    await service.analyze({ ...selection, kind: "paragraph" }, signal());
    const changed = { ...source, paragraphText: source.paragraphText + " Extra neighboring context." };
    await service.analyze(select(changed), signal());
    expect(analysis).toHaveBeenCalledTimes(3); expect(requests.map(request => request.kind)).toEqual(["sentence", "paragraph", "sentence"]);
  });

  it.each(["abort", "clear"])("does not cache an analysis that resolves after %s", async operation => {
    const result = deferred<SelectionAnalysis>(), selected = new AbortController(), selection = select(document().sentences[0]);
    const analysis = vi.fn(async () => analysis.mock.calls.length === 1 ? result.promise : analyzed);
    const service = new SelectionService(providers(undefined, analysis));
    const reading = service.analyze(selection, selected.signal), cancelled = expect(reading).rejects.toThrow(/cancel/i);
    await flush(); if (operation === "abort") selected.abort(); else service.clear();
    await cancelled; result.resolve({ ...analyzed, summary: "过期分析" }); await flush();
    expect(await service.analyze(selection, signal())).toEqual(analyzed); expect(analysis).toHaveBeenCalledTimes(2);
  });

  it("keeps separate service configurations from sharing analysis results", async () => {
    const selection = select(document().sentences[0]), analysis = vi.fn(async () => analyzed);
    const first = new SelectionService(providers(undefined, analysis)), second = new SelectionService(providers(undefined, analysis));
    await first.analyze(selection, signal()); await second.analyze(selection, signal()); expect(analysis).toHaveBeenCalledTimes(2);
  });

  it("bounds completed analysis history and refreshes recently used entries", async () => {
    const analysis = vi.fn(async () => analyzed), service = new SelectionService(providers(undefined, analysis));
    const selections = Array.from({ length: 65 }, (_, index) => select(document(`Sample number ${index} deforms.`).sentences[0]));
    for (const selection of selections.slice(0, 64)) await service.analyze(selection, signal());
    await service.analyze(selections[0], signal()); await service.analyze(selections[64], signal());
    await service.analyze(selections[0], signal()); expect(analysis).toHaveBeenCalledTimes(65);
    await service.analyze(selections[1], signal()); expect(analysis).toHaveBeenCalledTimes(66);
  });
});

it("1.5.0/3 — sentence context stays around the target across long asymmetric paragraphs", async () => {
  await fc.assert(fc.asyncProperty(fc.nat(240), fc.nat(240), async (left, right) => {
    const s = document("The rock deforms.").sentences[0], before = "Past data. ".repeat(left);
    s.paragraphText = before + s.text + " Other data.".repeat(right);
    s.paragraphStart = before.length;
    const analysis = vi.fn(async (_request: SelectionAnalysisRequest) => analyzed);
    const service = new SelectionService(providers(undefined, analysis));
    await service.analyze(select(s), signal());
    const context = analysis.mock.calls[0][0].context!;
    expect(context).toContain(s.text);
    expect(context.length).toBeLessThanOrEqual(600);
    expect(s.paragraphText).toContain(context);
    service.clear();
  }), cases(32));
});

it("1.5.0/2 — changing a selection before a cache hit resumes suppresses success and late progress", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom("analysis", "sentence", "paragraph"), fc.boolean(), async (mode, abort) => {
    const service = new SelectionService(providers(undefined, async () => analyzed, async () => "段落"));
    const sentence = document().sentences[0], target = select(sentence, sentence.text, mode === "paragraph" ? mode : "sentence");
    const load = (signal: AbortSignal, progress?: (text: string) => void) => mode === "analysis"
      ? service.analyze(target, signal) : service.translate(target, signal, progress);
    const first = await load(signal()), controller = new AbortController(), progress = vi.fn();
    const ready = load(controller.signal, progress);
    progress.mockClear();
    if (abort) controller.abort();
    else service.cancelSelection();
    await expect(ready).rejects.toThrow(/cancelled/i);
    expect(progress).not.toHaveBeenCalled();
    expect(await load(signal())).toEqual(first);
    service.clear();
  }), cases(15));
});

it("1.5.0/6 — a large paragraph retains the same 16 warmers without tokenizing work that cannot start", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 17, max: 160 }), async count => {
    const { sentences } = document(Array.from({ length: count }, (_, i) => "Sample " + i + " deforms.").join(" "));
    const fragments = sentences.map(full), selected = sentences.map(s => s.text).join(" ");
    const touched = new Set<string>(), calls: string[] = [];
    for (const s of sentences) {
      const tokens = s.tokens;
      Object.defineProperty(s, "tokens", { get: () => { touched.add(s.id); return tokens; } });
    }
    const service = new SelectionService(providers(async s => { calls.push(s.id); return translated; }, undefined, async r => {
      expect(r.text).toBe(selected);
      return "完整段落";
    }), 8);
    expect(await service.translate({ text: selected, kind: "paragraph", fragments }, signal())).toBe("完整段落");
    await flush();
    const expected = sentences.slice(-16).map(s => s.id);
    expect([...touched]).toEqual(expected);
    expect(calls).toEqual(expected);
    service.clear();
  }), cases(18));
});

describe("foreground selection priority", () => {
  it("releases an occupied slot from an unobserved sentence warmer", async () => {
    const model = document("The rock deforms. Granite creeps."), [first, second] = model.sentences;
    const calls: string[] = [];
    let background!: AbortSignal;
    const service = new SelectionService(providers(async (sentence, request) => {
      calls.push(sentence.text);
      if (sentence.id === first.id) {
        background = request;
        await new Promise<void>((_, reject) => request.addEventListener("abort", () => reject(new Error("aborted"))));
      }
      return { ...translated, translation: sentence.text };
    }), 1);
    await service.translate(select(first, "rock", "word"), signal()); await flush();
    expect(background.aborted).toBe(false);
    const next = service.translate(select(second, "Granite", "word"), signal());
    await flush();
    expect(background.aborted).toBe(true);
    expect(await next).toBe("Granite");
    expect(calls.slice(0, 3)).toEqual(["rock", first.text, "Granite"]);
    service.clear();
  });
  it("does not evict a warmer after playback has subscribed", async () => {
    const [first, second] = document("The rock deforms. Granite creeps.").sentences;
    const hold = deferred<SentenceInsight>();
    let request!: AbortSignal;
    const api = providers(async (s, value) => {
      if (s.id === first.id) { request = value; return hold.promise; }
      return translated;
    });
    const service = new SelectionService(api, 1);
    await service.translate(select(first, "rock", "word"), signal()); await flush();
    const playback = service.wrap(api).insight(first, signal());
    const next = service.translate(select(second, "Granite", "word"), signal()); await flush();
    expect(request.aborted).toBe(false);
    hold.resolve(translated);
    expect(await playback).toEqual(translated); expect(await next).toBe(translated.translation);
    service.clear();
  });
  it("protects explicit word results from 80 background fills while keeping their exact context", async () => {
    const words = Array.from({ length: 80 }, (_, i) => document("The rock " + i + " deforms.").sentences[0]);
    const api = providers(vi.fn(async (s: SentenceRef) => ({ ...translated, translation: s.paragraphText })));
    const service = new SelectionService(api, 2);
    for (const word of words) { expect(await service.translate(select(word, "rock", "word"), signal())).toBe(word.text); await flush(); }
    expect(api.insight).toHaveBeenCalledTimes(160);
    for (const word of words) expect(await service.translate(select(word, "rock", "word"), signal())).toBe(word.text);
    expect(api.insight).toHaveBeenCalledTimes(160);
    service.clear();
    await service.translate(select(words[0], "rock", "word"), signal()); await flush();
    expect(api.insight).toHaveBeenCalledTimes(162); service.clear();
  });
});
