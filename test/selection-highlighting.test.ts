import { fc, cases } from "./properties";
import { describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { selectionSpeechSentence } from "../src/selection-model";
import { SelectionSpeech } from "../src/selection-speech";
import type { AudioOutput, Providers } from "../src/engine";
import type { SpeechClip } from "../src/types";
import type { SourceUnits } from "../src/source-units";
const spans = (units: SourceUnits) => Array.from({ length: units.length }, (_, index) => units.at(index));

function target(text = "first second third", documentId = "selection") {
  const sentence = buildDocument({ content: [{ content: [{ text }] }] }, documentId).sentences[0];
  return selectionSpeechSentence({ text: sentence.text, kind: "sentence", fragments: [{ sentence, start: 0, end: sentence.text.length }] });
}
function fixture(sentence = target()) {
  let allowed = true, next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const win = { requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => { frames.set(++next, callback); return next; }),
    cancelAnimationFrame: vi.fn((id: number) => { frames.delete(id); }) } as unknown as Window;
  const output: AudioOutput = { currentTime: 0, ended() {}, error() {}, load: vi.fn(), play: vi.fn(async () => {}), pause() {}, stop: vi.fn(), setRate() {} };
  const clip: SpeechClip = { audio: new Blob(["audio"]), timings: sentence.tokens.map((token, index) => ({ start: index * .4, end: index * .4 + .2, tokenIds: [token.id] })), granularity: "word" };
  const providers: Providers = { audioScope: "voice", speech: vi.fn(async () => clip), insight: vi.fn() }, service = new SelectionSpeech(() => output, () => allowed), tokens = vi.fn();
  const tracking = { sentence, window: win, tokens };
  const tick = () => { const [id, callback] = [...frames][0] || []; if (callback) { frames.delete(id); callback(0); } };
  return { service, output, providers, clip, tracking, tokens, win, frames, tick, block: () => { allowed = false; } };
}
describe("selection source and genuine audio alignment", () => {
  it("retains only selected words and their exact canonical source spans", () => {
    const sentence = buildDocument({ content: [{ content: [{ text: "Another model works." }] }] }, "source").sentences[0];
    const selected = selectionSpeechSentence({ text: "model", kind: "word", fragments: [{ sentence, start: 8, end: 13 }] });
    expect(selected.text).toBe("model"); expect(selected.paragraphText).toBe("model"); expect(selected.contextComplete).toBe(false);
    expect(spans(selected.units)).toEqual(spans(sentence.units.slice(8, 13))); expect(selected.tokens.map(token => token.text)).toEqual(["model"]);
  });
  it("maps a paragraph across sentence boundaries while leaving separators unmapped", () => {
    const document = buildDocument({ content: [{ content: [{ text: "First works. Second works." }] }] }, "paragraph");
    const fragments = document.sentences.map(sentence => ({ sentence, start: 0, end: sentence.text.length })), text = fragments.map(fragment => fragment.sentence.text).join(" ");
    const selected = selectionSpeechSentence({ text, kind: "paragraph", fragments });
    expect(selected.units.at(document.sentences[0].text.length)).toBeNull();
    expect(spans(selected.units.slice(document.sentences[0].text.length + 1))).toEqual(spans(document.sentences[1].units)
      .map((unit, index) => /\s/u.test(document.sentences[1].text[index]) ? null : unit));
  });
  it("does not guess positions when fragments do not match the selection", () => {
    const sentence = target(), selected = selectionSpeechSentence({ text: "different words", kind: "sentence", fragments: [{ sentence, start: 0, end: 5 }] });
    expect(spans(selected.units).every(unit => unit === null)).toBe(true); expect(selected.text).toBe("different words");
  });
  it("keeps pronunciation playing when the PDF mapper throws on the first or a later word", async () => {
    const f = fixture(), update = vi.fn();
    f.tokens.mockImplementation(() => { throw new TypeError("span.blockRef is undefined"); });
    await f.service.pronounce(f.tracking.sentence.text, f.providers, update, f.tracking);
    expect(update).toHaveBeenLastCalledWith("playing");
    f.output.currentTime = .45; f.tick();
    expect(f.tokens).toHaveBeenCalledTimes(2); expect(f.output.stop).not.toHaveBeenCalled();
    f.output.ended(); expect(update).toHaveBeenLastCalledWith("ready"); expect(f.frames.size).toBe(0);
  });
  it("uses the audio clock for tokens and clears a real gap rather than inventing timings", async () => {
    const f = fixture(); await f.service.pronounce(f.tracking.sentence.text, f.providers, vi.fn(), f.tracking);
    expect(f.tokens).toHaveBeenLastCalledWith([f.tracking.sentence.tokens[0].id]);
    f.output.currentTime = .3; f.tick(); expect(f.tokens).toHaveBeenLastCalledWith([]);
    f.output.currentTime = .45; f.tick(); expect(f.tokens).toHaveBeenLastCalledWith([f.tracking.sentence.tokens[1].id]);
    f.output.ended(); expect(f.tokens).toHaveBeenLastCalledWith([]); expect(f.frames.size).toBe(0); expect(f.win.cancelAnimationFrame).toHaveBeenCalled();
  });
  it("remaps cached audio timings when the same text is selected at another location", async () => {
    const f = fixture(), other = target(f.tracking.sentence.text, "another-source");
    await f.service.pronounce(f.tracking.sentence.text, f.providers, vi.fn(), f.tracking);
    await f.service.pronounce(other.text, f.providers, vi.fn(), { ...f.tracking, sentence: other });
    expect(f.providers.speech).toHaveBeenCalledOnce(); expect(f.tokens).toHaveBeenLastCalledWith([other.tokens[0].id]);
    const loaded = vi.mocked(f.output.load).mock.calls.at(-1)![0]; expect(loaded.timings[1].tokenIds).toEqual([other.tokens[1].id]); f.service.stop();
  });
  it.each(["missing", "unknown-id", "negative", "infinite", "noncontiguous"])("never promotes %s timestamps into highlighting, including from cache", async kind => {
    const f = fixture(), ids = f.tracking.sentence.tokens.map(token => token.id);
    f.clip.timings = kind === "missing" ? [] : [{ start: kind === "negative" ? -1 : 0, end: kind === "infinite" ? Infinity : .2,
      tokenIds: kind === "unknown-id" ? ["unknown", ids[0]] : kind === "noncontiguous" ? [ids[0], ids[2]] : [ids[0]] }];
    await f.service.pronounce(f.tracking.sentence.text, f.providers, vi.fn(), f.tracking);
    await f.service.pronounce(f.tracking.sentence.text, f.providers, vi.fn(), f.tracking);
    expect(f.tokens.mock.calls.every(([tokens]) => tokens.length === 0)).toBe(true); expect(f.frames.size).toBe(0); f.service.stop();
  });
  it.each(["stop", "error", "blocked"])("clears highlights and cancels frames on %s", async kind => {
    const f = fixture(); await f.service.pronounce(f.tracking.sentence.text, f.providers, vi.fn(), f.tracking);
    if (kind === "stop") f.service.stop(); else if (kind === "error") f.output.error("failed"); else { f.block(); f.tick(); }
    expect(f.tokens).toHaveBeenLastCalledWith([]); expect(f.frames.size).toBe(0); expect(f.output.stop).toHaveBeenCalled();
  });
  it("does not send an inconsistent tracking sentence instead of the requested text", async () => {
    const f = fixture(); await f.service.pronounce("selected word", f.providers, vi.fn(), f.tracking);
    const sent = vi.mocked(f.providers.speech).mock.calls[0][0]; expect(sent.text).toBe("selected word"); expect(sent.paragraphText).toBe("selected word");
    expect(f.tokens).not.toHaveBeenCalled(); f.service.stop();
  });
});

it("1.3.0/5 1.3.1/7 case-pronunciation — cached pronunciation follows the new source even after repeated re-selection and gaps", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.nat(2), { minLength: 2, maxLength: 12 }), async indices => {
    const f = fixture(target(undefined, "source-0"));
    for (const [place, index] of indices.entries()) {
      const sentence = target(f.tracking.sentence.text, "source-" + place);
      f.output.currentTime = index * .4 + .1;
      await f.service.pronounce(sentence.text, f.providers, vi.fn(), { ...f.tracking, sentence });
      expect(f.tokens).toHaveBeenLastCalledWith([sentence.tokens[index].id]);
      f.output.currentTime += .2; f.tick(); expect(f.tokens).toHaveBeenLastCalledWith([]);
    }
    expect(f.providers.speech).toHaveBeenCalledOnce();
    f.service.stop(); expect(f.frames.size).toBe(0);
  }), cases(20));
});

describe("selection and reading share only identical speech requests", () => {
  it("remaps reusable short speech from selection to playback", async () => {
    const f = fixture(), next = target(f.tracking.sentence.text, "other");
    Object.assign(f.clip, { reusableAcrossModes: true, identity: f.providers.audioScope });
    await f.service.pronounce(f.tracking.sentence.text, f.providers, vi.fn(), f.tracking);
    const read = f.service.wrap(f.providers);
    const clip = await read.speech(next, new AbortController().signal);
    expect(f.providers.speech).toHaveBeenCalledOnce();
    expect(clip.timings.map(t => t.tokenIds)).toEqual(next.tokens.map(t => [t.id]));
    await read.speech({ ...next, tokens: next.tokens.slice(1) }, new AbortController().signal);
    expect(f.providers.speech).toHaveBeenCalledTimes(2);
    f.service.clear();
  });
  it("remaps a completed listening clip to a different selection and drops it after clear", async () => {
    const f = fixture(), next = target(f.tracking.sentence.text, "other");
    Object.assign(f.clip, { reusableAcrossModes: true, identity: f.providers.audioScope });
    await f.service.wrap(f.providers).speech(f.tracking.sentence, new AbortController().signal);
    await f.service.pronounce(next.text, f.providers, vi.fn(), { ...f.tracking, sentence: next });
    expect(f.providers.speech).toHaveBeenCalledOnce();
    expect(f.tokens).toHaveBeenLastCalledWith([next.tokens[0].id]);
    f.service.clear();
    await f.service.pronounce(next.text, f.providers, vi.fn(), { ...f.tracking, sentence: next });
    expect(f.providers.speech).toHaveBeenCalledTimes(2);
    f.service.clear();
  });
  it("never offers selection-only fallback audio to the listener", async () => {
    const f = fixture();
    await f.service.pronounce(f.tracking.sentence.text, f.providers, vi.fn(), f.tracking);
    await f.service.wrap(f.providers).speech(f.tracking.sentence, new AbortController().signal);
    expect(f.providers.speech).toHaveBeenCalledTimes(2); f.service.clear();
  });
});
