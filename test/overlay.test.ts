import { fc, cases } from "./properties";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { Engine, type AudioOutput, type PlaybackState } from "../src/engine";
import { Overlay, placeGloss } from "../src/ui";
import type { ScreenRect, ZoteroAdapter } from "../src/zotero-adapter";
import type { SentenceInsight, SentenceRef, SpeechClip } from "../src/types";
describe("word-local gloss geometry", () => {
  const word = { left: 200, right: 240, top: 100, bottom: 116 };
  it("prefers above the actual word without overlapping it", () => {
    const result = placeGloss(word, 180, 32, 600, 500)!;
    expect(result.top + 32).toBeLessThan(word.top); expect(result.left).toBeGreaterThanOrEqual(8);
  });
  it("uses below only if above is outside the viewport", () => {
    expect(placeGloss({ ...word, top: 2, bottom: 18 }, 180, 32, 600, 500)!.top).toBeGreaterThan(18);
  });
  it("clamps horizontally and hides invisible words or impossible placement", () => {
    expect(placeGloss({ ...word, left: 590, right: 610 }, 180, 32, 600, 500)!.left + 180).toBeLessThanOrEqual(592);
    expect(placeGloss({ ...word, top: 600, bottom: 620 }, 180, 32, 600, 500)).toBeUndefined();
    expect(placeGloss({ ...word, top: 1, bottom: 499 }, 180, 32, 600, 500)).toBeUndefined();
  });
});

class Element {
  children: Element[] = []; parent?: Element; className = ""; id = ""; textContent = ""; hidden = false;
  dataset: Record<string, string> = {}; style: Record<string, string> = {};
  constructor(readonly tagName: string, readonly ownerDocument: DocumentStub) {}
  setAttribute() {}
  append(...children: Element[]) { children.forEach(child => { child.parent = this; this.children.push(child); }); }
  replaceChildren(...children: Element[]) { this.children.forEach(child => { child.parent = undefined; }); this.children = []; this.append(...children); }
  contains(element: Element): boolean { return element === this || this.children.some(child => child.contains(element)); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = undefined; }
  all(className: string): Element[] { return this.children.flatMap(child => [...(child.className.split(" ").includes(className) ? [child] : []), ...child.all(className)]); }
  getBoundingClientRect() {
    const width = this.className === "l4r-card" ? 300 : 104, height = this.className === "l4r-card" ? 58 : 26;
    const left = Number.parseFloat(this.style.left || "0"), top = Number.parseFloat(this.style.top || "0");
    return { left, right: left + width, top, bottom: top + height, width, height };
  }
}
class DocumentStub {
  body = new Element("body", this); head = new Element("head", this); documentElement = this.head;
  createElement(tag: string) { return new Element(tag, this); }
  createElementNS(_namespace: string, tag: string) { return this.createElement(tag); }
  getElementById(id: string): Element | undefined {
    const search = (element: Element): Element | undefined => element.id === id ? element : element.children.map(search).find(Boolean);
    return search(this.head) || search(this.body);
  }
}
class WindowStub {
  document = new DocumentStub(); innerWidth = 800; innerHeight = 600;
  listeners = new Map<string, Set<() => void>>();
  requestAnimationFrame = vi.fn((callback: () => void) => setTimeout(callback, 16));
  cancelAnimationFrame = vi.fn((id: ReturnType<typeof setTimeout>) => clearTimeout(id));
  MutationObserver = class { observe() {} disconnect() {} };
  addEventListener(type: string, listener: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: () => void) { this.listeners.get(type)?.delete(listener); }
  emit(type: string) { for (const listener of this.listeners.get(type) || []) listener(); }
}
const instances: Overlay[] = [];
function mounted() {
  const win = new WindowStub();
  const sentence = buildDocument({ content: [{ content: [{ text: "Cells alter metabolism rapidly." }] }] }, "overlay").sentences[0];
  let shift = 0;
  const word = (index: number): ScreenRect => ({ left: 100 + index * 180, right: 140 + index * 180, top: 170 + shift, bottom: 186 + shift });
  const adapter = { window: win,
    positions: (_sentence: unknown, ids?: string[]) => ids?.length ? ids.map(id => ({ token: sentence.tokens.findIndex(t => t.id === id) })) : [{ token: -1 }],
    screenRects: (positions: { token: number }[]) => positions.map(p => p.token < 0 ? { left: 80, right: 740, top: 80 + shift, bottom: 300 + shift } : word(p.token))
  };
  const overlay = new Overlay(adapter as unknown as ZoteroAdapter); instances.push(overlay);
  const state: PlaybackState = { status: "playing", index: 0, sentence, tokenIds: [sentence.tokens[0].id],
    wordTimestamps: true, granularity: "word", translationEnabled: true,
    insight: { translation: "细胞迅速改变代谢。", contextTruncated: false,
      glosses: sentence.tokens.map((token, i) => ({ tokenIds: [token.id], meaning: ["细胞", "改变", "代谢", "迅速"][i] })) } };
  const show = (index: number, changes: Partial<PlaybackState> = {}) => { Object.assign(state, { tokenIds: [sentence.tokens[index].id] }, changes); overlay.update({ ...state }); vi.advanceTimersByTime(16); };
  const shown = () => win.document.body.all("l4r-word-gloss").filter(element => !element.hidden);
  return { win, adapter, overlay, state, sentence, show, shown, move: (offset: number) => { shift = offset; } };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => { for (const overlay of instances.splice(0)) overlay.dispose(); vi.useRealTimers(); });

describe("current-word glosses during real Overlay updates", () => {
  it.each([12, 571])("keeps both the translation and the timed gloss visible near the viewport edge at %i", top => {
    const { win, adapter, show, shown } = mounted();
    adapter.screenRects = positions => positions.map(p => ({ left: 100, right: p.token < 0 ? 380 : 142, top, bottom: top + 16 }));
    show(0);
    expect(shown().map(el => el.textContent)).toEqual(["细胞"]);
    const card = win.document.body.all("l4r-card")[0], gloss = shown()[0].getBoundingClientRect();
    expect(card.hidden).toBe(false);
    const box = card.getBoundingClientRect();
    expect(gloss.bottom < box.top || gloss.top > box.bottom).toBe(true);
    expect(gloss.bottom < top || gloss.top > top + 16).toBe(true);
  });
  it("coalesces many progress updates into one layout using the latest word and translation", () => {
    const { overlay, adapter, state, sentence, shown, win } = mounted();
    const positions = vi.spyOn(adapter, "positions");
    for (let i = 0; i < 32; i++) overlay.update({ ...state, tokenIds: [sentence.tokens[i % 4].id],
      insight: { ...state.insight!, translation: `译文${i}` } });
    expect(positions).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(16);
    expect(positions).toHaveBeenCalledTimes(2);
    expect(shown().map(element => element.textContent)).toEqual(["迅速"]);
    expect(win.document.body.all("l4r-translation")[0].textContent).toBe("译文31");
    overlay.update({ ...state, status: "idle", sentence: undefined });
    expect(shown()).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
  });

  it("anchors one enabled phrase to its first word, then clears it when playback leaves the phrase", () => {
    const { show, shown, state, sentence } = mounted();
    state.insight!.glosses = [{ tokenIds: sentence.tokens.slice(0, 2).map(token => token.id), meaning: "细胞改变" }];
    show(0); expect(shown()).toHaveLength(0);
    show(0, { glossMode: "phrase" }); expect(shown().map(element => element.textContent)).toEqual(["细胞改变"]);
    expect(shown()[0].dataset.phrase).toBe("Cells alter");
    const body = shown()[0].ownerDocument.body;
    expect(body.all("l4r-phrase-mark")).toHaveLength(2);
    show(0, { tokenIds: [], phraseGap: sentence.tokens.slice(0, 2).map(t => t.id) });
    expect(shown()[0].dataset.phrase).toBe("Cells alter");
    expect(body.all("l4r-highlight-word")).toHaveLength(0);
    show(0, { phraseGap: undefined });
    expect(body.all("l4r-highlight-word")).toHaveLength(1);
    const left = shown()[0].style.left; show(1);
    expect(shown()[0].dataset.phrase).toBe("Cells alter");
    expect(shown().map(element => element.textContent)).toEqual(["细胞改变"]); expect(shown()[0].style.left).toBe(left);
    show(2); expect(shown()).toHaveLength(0); expect(body.all("l4r-phrase-mark")).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
  });

  it("does not concatenate independent word meanings for a multi-word speech timestamp", () => {
    const { show, shown, state, sentence } = mounted(), ids = sentence.tokens.slice(0, 2).map(token => token.id);
    show(0, { tokenIds: ids, wordTimestamps: false, granularity: "phrase", glossMode: "phrase" });
    expect(shown()).toHaveLength(0);
    state.insight!.glosses = [{ tokenIds: ids, meaning: "细胞改变" }];
    show(0, { tokenIds: ids }); expect(shown().map(element => element.textContent)).toEqual(["细胞改变"]);
    show(0, { tokenIds: sentence.tokens.slice(1, 3).map(token => token.id) }); expect(shown()).toHaveLength(0);
  });

  it.each(["gapped", "whole sentence"])("does not display a %s gloss in phrase mode", shape => {
    const { show, shown, state, sentence } = mounted(), ids = sentence.tokens.map(token => token.id);
    state.insight!.glosses = [{ tokenIds: shape === "gapped" ? [ids[0], ids[2]] : ids, meaning: "无效词组" }];
    show(0, { glossMode: "phrase" }); expect(shown()).toHaveLength(0);
  });

  it("replaces a fast previous gloss immediately with only the current word's meaning", () => {
    const { show, shown } = mounted(); show(0);
    expect(shown().map(element => element.textContent)).toEqual(["细胞"]);
    vi.advanceTimersByTime(100); show(1);
    expect(shown().map(element => element.textContent)).toEqual(["改变"]);
    vi.advanceTimersByTime(1500);
    expect(shown().map(element => element.textContent)).toEqual(["改变"]);
  });

  it("reanchors the current gloss on zoom/scroll and clears it when translation is disabled", () => {
    const { win, show, shown, move } = mounted(); show(1);
    const current = shown()[0], oldTop = Number.parseFloat(current.style.top);
    move(40); win.emit("scroll"); vi.advanceTimersByTime(16);
    expect(Number.parseFloat(current.style.top)).toBe(oldTop + 40);
    show(2); show(2, { translationEnabled: false });
    expect(shown()).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the paused current gloss but clears it on navigation, stop and disposal", () => {
    const { show, shown, state, sentence, overlay, win, adapter } = mounted(); show(0);
    vi.advanceTimersByTime(100); show(1, { status: "paused" });
    vi.advanceTimersByTime(1500); expect(shown().map(element => element.textContent)).toEqual(["改变"]);
    overlay.update({ ...state, sentence: { ...sentence, id: "next-sentence" }, tokenIds: [], insight: undefined, granularity: "none" });
    expect(shown()).toHaveLength(0);
    show(0, { status: "playing" }); show(1);
    overlay.update({ ...state, status: "idle", sentence: undefined });
    expect(shown()).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
    show(0); show(1);
    const otherWindow = new WindowStub(); adapter.window = otherWindow; overlay.dispose();
    expect(shown()).toHaveLength(0); expect(vi.getTimerCount()).toBe(0); expect(win.listeners.get("scroll")?.size).toBe(0);
  });

  it("shows basic-word meanings but rejects a phrase entry covering the current word", () => {
    const { show, shown, sentence, state } = mounted();
    sentence.tokens[0].text = "The"; state.insight!.glosses[0].meaning = "该"; show(0);
    expect(shown().map(element => element.textContent)).toEqual(["该"]);
    state.insight!.glosses[0] = { tokenIds: sentence.tokens.slice(0, 2).map(token => token.id), meaning: "该变化" };
    show(0); expect(shown()).toHaveLength(0);
  });
});

const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); vi.advanceTimersByTime(16); };
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
class Output implements AudioOutput {
  currentTime = 0; ended = () => {}; error = (_message: string) => {};
  load() { this.currentTime = 0; } async play() {} pause() {} stop() { this.currentTime = 0; } setRate() {}
}
function playbackOverlay(nextGranularity: "word" | "none" = "word") {
  const win = new WindowStub(), output = new Output();
  const model = buildDocument({ content: [{ content: [{ text: "Cells alter metabolism. Proteins modify pathways." }] }] }, "boundary");
  let shift = 0;
  const adapter = { window: win,
    positions: (sentence: SentenceRef, ids?: string[]) => (ids?.length ? ids.map(id => sentence.tokens.findIndex(t => t.id === id)) : [-1])
      .map(token => ({ sentence: model.sentences.indexOf(sentence), token })),
    screenRects: (positions: { sentence: number; token: number }[]) => positions.map(({ sentence, token }) => {
      const top = 170 + sentence * 180 + shift;
      return token < 0 ? { left: 80, right: 740, top, bottom: top + 16 }
        : { left: 100 + token * 180, right: 140 + token * 180, top, bottom: top + 16 };
    })
  };
  const overlay = new Overlay(adapter as unknown as ZoteroAdapter); instances.push(overlay);
  const secondAudio = deferred<SpeechClip>();
  const clip = (sentence: SentenceRef, granularity: "word" | "none" = "word"): SpeechClip => ({ audio: new Blob(["audio"]), granularity,
    timings: granularity === "word" ? sentence.tokens.map((token, i) => ({ start: i * 0.1, end: (i + 1) * 0.1, tokenIds: [token.id] })) : [] });
  const meanings = [["细胞", "改变", "代谢"], ["蛋白质", "修饰", "途径"]];
  const engine = new Engine(output, { speech: sentence => sentence === model.sentences[1] ? secondAudio.promise : Promise.resolve(clip(sentence)),
    insight: async sentence => ({ translation: "当前句译文", contextTruncated: false,
      glosses: sentence.tokens.map((token, i) => ({ tokenIds: [token.id], meaning: meanings[model.sentences.indexOf(sentence)][i] })) } satisfies SentenceInsight)
  });
  engine.subscribe(state => overlay.update(state));
  const shown = () => win.document.body.all("l4r-word-gloss").filter(element => !element.hidden);
  const tick = (token: number) => { output.currentTime = token * 0.1 + 0.01; engine.tick(); vi.advanceTimersByTime(16); };
  return { win, output, engine, model, tick, shown, overlay,
    readyNext: () => secondAudio.resolve(clip(model.sentences[1], nextGranularity)), move: (offset: number) => { shift = offset; } };
}

describe("current-word glosses through the Engine and Overlay boundary", () => {
  it("clears a sentence's final word during natural buffering and shows only the next spoken word", async () => {
    const { engine, output, model, shown, tick, readyNext, win, move } = playbackOverlay();
    try {
      await engine.start(model, 0); tick(2);
      expect(shown()[0].textContent).toBe("代谢");
      output.ended();
      expect(engine.state.status).toBe("buffering"); expect(shown()).toHaveLength(0);
      readyNext(); await flush(); tick(0);
      expect(engine.state.status).toBe("playing");
      expect(shown().map(element => element.textContent)).toEqual(["蛋白质"]);
      const current = shown()[0], top = Number.parseFloat(current.style.top);
      move(24); win.emit("scroll"); vi.advanceTimersByTime(16);
      expect(Number.parseFloat(current.style.top)).toBe(top + 24);
    } finally { engine.stop(); readyNext(); await flush(); }
  });

  it("clears the final meaning immediately when playback completes", async () => {
    const { engine, output, model, shown, tick, readyNext, win } = playbackOverlay();
    try {
      readyNext(); await engine.start(model, 1); tick(2);
      expect(shown().map(element => element.textContent)).toEqual(["途径"]);
      output.ended(); await flush();
      expect(engine.state.status).toBe("complete"); expect(shown()).toHaveLength(0);
      expect(win.document.body.all("l4r-card")[0].hidden).toBe(true);
      expect(win.document.body.all("l4r-layer")[0].hidden).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally { engine.stop(); }
  });

  it.each(["jump", "repeat", "translation off", "stop"] as const)("clears the current meaning immediately on explicit %s", async action => {
    const { engine, model, shown, tick, readyNext } = playbackOverlay();
    try {
      await engine.start(model, 0); tick(2);
      expect(shown().map(element => element.textContent)).toEqual(["代谢"]);
      if (action === "jump") void engine.jump(1);
      else if (action === "repeat") void engine.repeat();
      else if (action === "translation off") engine.setTranslationEnabled(false);
      else engine.stop();
      expect(shown()).toHaveLength(0); vi.advanceTimersByTime(16); expect(vi.getTimerCount()).toBe(0);
    } finally { engine.stop(); readyNext(); await flush(); }
  });

  it("keeps meanings hidden for clips without word timestamps or failed preparation", async () => {
    const { engine, output, model, shown, tick, readyNext } = playbackOverlay("none");
    try {
      await engine.start(model, 0); tick(2); output.ended();
      expect(shown()).toHaveLength(0);
      readyNext(); await flush();
      expect(engine.state.status).toBe("playing"); expect(engine.state.granularity).toBe("none");
      expect(shown()).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
      await engine.jump(0); tick(2); output.ended();
      output.error("translation unavailable");
      expect(engine.state.status).toBe("error"); expect(shown()).toHaveLength(0);
    } finally { engine.stop(); readyNext(); await flush(); }
  });

  it("keeps a buffering boundary clear when paused and when the loaded clip lacks word timestamps", async () => {
    const { engine, output, model, shown, tick, readyNext } = playbackOverlay("none");
    try {
      await engine.start(model, 0); tick(2); output.ended(); engine.pause();
      expect(engine.state.status).toBe("paused"); expect(shown()).toHaveLength(0);
      readyNext(); await flush();
      expect(engine.state.status).toBe("paused"); expect(engine.state.granularity).toBe("none");
      expect(shown()).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
    } finally { engine.stop(); readyNext(); await flush(); }
  });
});

it("0.2.0/1 case-current-gloss — arbitrary token jumps, pauses and translation toggles show at most the current meaning", () => {
  const f = mounted();
  fc.assert(fc.property(fc.array(fc.tuple(fc.nat(3), fc.boolean(), fc.boolean()), { minLength: 1, maxLength: 20 }), actions => {
    for (const [index, enabled, paused] of actions) {
      f.show(index, { translationEnabled: enabled, status: paused ? "paused" : "playing", insight: enabled ? {
        translation: "译", contextTruncated: false, glosses: f.sentence.tokens.map((t, i) => ({ meaning: "义" + i, tokenIds: [t.id] }))
      } : undefined });
      expect(f.shown().map(node => node.textContent)).toEqual(enabled ? ["义" + index] : []);
    }
  }), cases(24));
});

it("0.3.0/3 0.2.0/1 — natural buffering, timing gaps and untimed clips never show the previous word", async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.boolean(), fc.nat(2), async (pause, timed, next) => {
    const f = playbackOverlay(timed ? "word" : "none");
    try {
      await f.engine.start(f.model, 0); f.tick(2);
      expect(f.shown()[0]?.textContent).toBe("代谢");
      f.output.ended();
      if (pause) f.engine.pause();
      expect(f.shown()).toHaveLength(0);
      f.readyNext(); await flush(); f.tick(next);
      expect(f.engine.state.status).toBe(pause ? "paused" : "playing");
      expect(f.shown().map(node => node.textContent)).toEqual(timed ? [["蛋白质", "修饰", "途径"][next]] : []);
      f.tick(5);
      expect(f.shown()).toHaveLength(0);
    } finally { f.engine.stop(); f.readyNext(); await flush(); f.overlay.dispose(); }
  }), cases(16));
});
