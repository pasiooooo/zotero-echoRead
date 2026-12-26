import { fc, cases } from "./properties";
import { describe, expect, it, vi } from "vitest";
import * as dictionary from "../src/dictionary";
import { SelectionPopup } from "../src/selection-popup";
import type { ScreenRect } from "../src/zotero-adapter";
import { paragraphRoleCase } from "./fixtures/selection-replies";

class NodeStub {
  children: NodeStub[] = []; className = ""; textContent = ""; hidden = false; dataset: Record<string, string> = {};
  properties: Record<string, string> = {};
  style = { setProperty: (name: string, value: string) => { this.properties[name] = value; } };
  classList = { add: (name: string) => { this.className += " " + name; } };
  constructor(readonly ownerDocument: any) {}
  append(...children: NodeStub[]) { this.children.push(...children); }
  replaceChildren(...children: NodeStub[]) { this.children = children; }
  setAttribute() {}
  addEventListener() {}
  all(): NodeStub[] { return [this, ...this.children.flatMap(child => child.all())]; }
}
describe("dictionary visibility", () => {
  const source = { kind: "mdict", index: "/dictionary.mdx", accent: "us" } as const;
  const make = () => Object.assign(Object.create(SelectionPopup.prototype), {
    selection: { kind: "word", text: "qzxcover" }, root: { append: vi.fn() },
    card: { dataset: {}, style: {} }, schedulePlacement: vi.fn(), disposed: false,
  });
  it.each(["missing", "recordings", "unavailable"] as const)("leaves the normal popup untouched for %s", async state => {
    const lookup = vi.spyOn(dictionary, "lookupDefinition").mockResolvedValueOnce({ state });
    try {
      const popup = make();
      const pending = popup.showDictionary(source, false);
      expect(popup.root.append).not.toHaveBeenCalled();
      await pending;
      expect(lookup).toHaveBeenCalledWith(source, "qzxcover");
      expect(popup.dictionary).toBeUndefined();
      expect(popup.card.dataset).toEqual({});
      expect(popup.root.append).not.toHaveBeenCalled();
      expect(popup.schedulePlacement).not.toHaveBeenCalled();
    } finally { lookup.mockRestore(); }
  });
  it("holds the painted width through late and consecutive misses without creating a dictionary", async () => {
    const lookup = vi.spyOn(dictionary, "lookupDefinition").mockResolvedValue({ state: "missing" });
    try {
      for (const firstPaintBeforeResult of [false, true]) {
        const popup = make();
        const pending = popup.showDictionary(source, false);
        if (firstPaintBeforeResult) popup.space = { fits: true };
        await pending;
        popup.space = { fits: true };
        const painted = firstPaintBeforeResult ? { wide: "true" } : {};
        expect(popup.card.dataset).toEqual(painted);
        for (const text of ["qzxnext", "qzxcover"]) {
          popup.selection.text = text;
          const next = popup.showDictionary(source, false);
          expect(popup.card.dataset).toEqual(painted);
          await next;
          expect(popup.card.dataset).toEqual(painted);
        }
        expect(popup.dictionary).toBeUndefined();
        expect(popup.schedulePlacement).not.toHaveBeenCalled();
      }
    } finally { lookup.mockRestore(); }
  });
  it("invalidates a late entry while reusing the live panel, even for the same spelling", async () => {
    const lookup = vi.spyOn(dictionary, "lookupDefinition").mockResolvedValueOnce({ state: "found" } as dictionary.LookupResult);
    try {
      const popup = make(); popup.lookupRevision = 0;
      const pending = popup.showDictionary(source, true);
      popup.cancelLookup();
      await pending;
      expect(popup.root.append).not.toHaveBeenCalled();
      expect(popup.dictionary).toBeUndefined();
    } finally { lookup.mockRestore(); }
  });
  it("removes the previous entry on a miss without removing translation or word navigation", async () => {
    const lookup = vi.spyOn(dictionary, "lookupDefinition").mockResolvedValue({ state: "missing" });
    try {
      for (const translated of [true, false]) {
        const popup = make(), view = { pending: vi.fn(), dispose: vi.fn() };
        Object.assign(popup, { dictionary: view, heading: { hidden: true }, translation: { hidden: !translated } });
        popup.card.remove = vi.fn(); popup.card.dataset.dictionary = "true";
        await popup.showDictionary(source, true);
        expect(view.dispose).toHaveBeenCalledOnce(); expect(popup.dictionary).toBeUndefined();
        expect(popup.heading.hidden).toBe(false);
        expect(popup.card.dataset.dictionary).toBeUndefined();
        expect(popup.card.remove).toHaveBeenCalledTimes(translated ? 0 : 1);
        expect(popup.disposed).toBe(false);
      }
    } finally { lookup.mockRestore(); }
  });
  it("ignores a late dictionary hit after closing the selection", async () => {
    const lookup = vi.spyOn(dictionary, "lookupDefinition").mockResolvedValueOnce({ state: "found" } as dictionary.LookupResult);
    try {
      const popup = make();
      const pending = popup.showDictionary(source, true);
      popup.disposed = true;
      await pending;
      expect(popup.root.append).not.toHaveBeenCalled();
      expect(popup.dictionary).toBeUndefined();
    } finally { lookup.mockRestore(); }
  });
});

describe("sentence ownership in the analysis view", () => {
  it("puts the paragraph role and meaning on one annotation line and colours equal prefixes equally", () => {
    const doc = { createElementNS: () => new NodeStub(doc) }, analysis = new NodeStub(doc), source = new NodeStub(doc);
    const popup = Object.assign(Object.create(SelectionPopup.prototype), { disposed: false, root: { ownerDocument: doc }, source, analysis,
      translation: new NodeStub(doc), selection: { kind: "paragraph", text: paragraphRoleCase.map(block => block.text).join(" "), fragments: [] }, position: vi.fn() });
    popup.analyzed({ summary: "", blocks: paragraphRoleCase.map(block => ({ ...block })) });
    const blocks = analysis.all().filter(node => node.className === "l4r-analysis-block");
    expect(blocks).toHaveLength(6);
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index], fixture = paragraphRoleCase[index];
      expect(block.children.map(node => node.className)).toEqual(["l4r-analysis-text", "l4r-analysis-annotation"]);
      expect(block.children[1].children.map(node => node.textContent)).toEqual([fixture.role + "：", fixture.meaning]);
      expect(block.all().some(node => node.className === "l4r-analysis-role")).toBe(false);
      expect(block.dataset.tone).toBe("paragraph");
    }
    const hues = blocks.map(block => block.properties["--l4r-role-hue"]);
    expect(new Set(hues.slice(0, 3)).size).toBe(3);
    expect(new Set(hues.slice(2)).size).toBe(1);
    expect(popup.copyText()).toContain("背景：介绍图书馆记录各阅览室温度的方式");
  });

  it("gives unknown paragraph labels distinct colours and preserves neutral skipped fragments", () => {
    const doc = { createElementNS: () => new NodeStub(doc) }, analysis = new NodeStub(doc), source = new NodeStub(doc);
    const roles = ["背景", "补充证据", "反例", "补充证据", "constructor", "片段"];
    const popup = Object.assign(Object.create(SelectionPopup.prototype), { disposed: false, root: { ownerDocument: doc }, source, analysis,
      selection: { kind: "paragraph", text: roles.map((_, index) => `Sentence ${index}.`).join(" "), fragments: [] }, position: vi.fn() });
    popup.analyzed({ summary: "", blocks: roles.map((role, index) => ({ text: `Sentence ${index}.`, role, meaning: "说明" })) });
    const blocks = analysis.all().filter(node => node.className === "l4r-analysis-block"), hues = blocks.map(block => block.properties["--l4r-role-hue"]);
    expect(hues[1]).toBe(hues[3]); expect(new Set([hues[0], hues[1], hues[2], hues[4]]).size).toBe(4);
    expect(blocks[5].dataset.tone).toBe("neutral"); expect(hues[5]).toBeUndefined();
  });

  it("keeps sentence grammar in its existing three-line layout", () => {
    const doc = { createElementNS: () => new NodeStub(doc) }, analysis = new NodeStub(doc), source = new NodeStub(doc);
    const popup = Object.assign(Object.create(SelectionPopup.prototype), { disposed: false, root: { ownerDocument: doc }, source, analysis,
      selection: { kind: "sentence", text: "Rocks move.", fragments: [] }, position: vi.fn() });
    popup.analyzed({ summary: "", blocks: [{ text: "Rocks", role: "主语", meaning: "岩石" }, { text: "move.", role: "谓语", meaning: "移动" }] });
    const blocks = analysis.all().filter(node => node.className === "l4r-analysis-block");
    expect(blocks[0].children.map(node => node.className)).toEqual(["l4r-analysis-role", "l4r-analysis-text", "l4r-analysis-meaning"]);
    expect(blocks[0].dataset.tone).toBe("subject");
  });
  it("keeps complete sentences as compact units in a single continuous paragraph", () => {
    const doc = { createElementNS: () => new NodeStub(doc) }, analysis = new NodeStub(doc), source = new NodeStub(doc);
    const popup = Object.assign(Object.create(SelectionPopup.prototype), { disposed: false, root: { ownerDocument: doc }, source, analysis,
      selection: { kind: "paragraph", text: "First sentence. Second sentence.", fragments: [] }, position: vi.fn() });
    popup.analyzed({ summary: "", blocks: [], sentences: [
      { text: "First sentence.", blocks: [{ text: "First sentence.", role: "背景", meaning: "第一句的含义" }] },
      { text: "Second sentence.", blocks: [{ text: "Second sentence.", role: "结果", meaning: "第二句的含义" }] }
    ], skippedFragments: 2 });
    const groups = analysis.all().filter(node => node.className === "l4r-analysis-block");
    expect(groups).toHaveLength(2);
    expect(groups[0].all().map(node => node.textContent)).toContain("第一句的含义");
    expect(groups[0].all().map(node => node.textContent)).not.toContain("第二句的含义");
    expect(groups[1].all().map(node => node.textContent)).toContain("第二句的含义");
    expect(analysis.all().filter(node => node.className === "l4r-analysis-blocks")).toHaveLength(1);
    expect(analysis.all().some(node => node.className === "l4r-analysis-sentence" || node.className === "l4r-analysis-sentence-label")).toBe(false);
    expect(analysis.all().some(node => node.textContent.includes("已略过 2 处"))).toBe(true);
  });
  it("retains actual selected text and a quiet notice when there is no complete sentence", () => {
    const doc = { createElementNS: () => new NodeStub(doc) }, analysis = new NodeStub(doc), source = new NodeStub(doc);
    const popup = Object.assign(Object.create(SelectionPopup.prototype), { disposed: false, root: { ownerDocument: doc }, source, analysis,
      selection: { kind: "sentence", text: "half a sentence" }, position: vi.fn() });
    popup.analyzed({ summary: "", blocks: [], unavailable: "选区中没有完整句子，已略过结构分析。" });
    expect(source.hidden).toBe(false); expect(analysis.textContent).toContain("已略过"); expect(analysis.children).toHaveLength(0);
  });
});

describe("complete and copyable panel diagnostics", () => {
  it("keeps long responses intact and copies both independent failures exactly once", () => {
    const doc = { createElementNS: () => new NodeStub(doc) }, analysis = new NodeStub(doc), translation = new NodeStub(doc);
    const popup = Object.assign(Object.create(SelectionPopup.prototype), { disposed: false, root: { ownerDocument: doc }, analysis, translation,
      source: new NodeStub(doc), retry: new NodeStub(doc), selection: { text: "Original selection.", kind: "sentence" }, position: vi.fn() });
    const raw = "[begin]" + "x".repeat(4000) + "[end]", other = "[translation detail]";
    popup.failed("analysis", "invalid JSON", raw); popup.failed("translation", "unavailable", other);
    expect(analysis.all().some(node => node.textContent === raw)).toBe(true);
    const copied = popup.copyText(); expect(copied).toContain("Original selection."); expect(copied).toContain("invalid JSON");
    expect(copied.split(raw)).toHaveLength(2); expect(copied.split(other)).toHaveLength(2);
  });
  it("preserves the analysis failure diagnostic when the independent translation recovers", () => {
    const doc = { createElementNS: () => new NodeStub(doc) }, analysis = new NodeStub(doc), translation = new NodeStub(doc);
    const popup = Object.assign(Object.create(SelectionPopup.prototype), { disposed: false, root: { ownerDocument: doc }, analysis, translation,
      source: new NodeStub(doc), retry: new NodeStub(doc), selection: { text: "Original selection.", kind: "sentence" }, position: vi.fn() });
    popup.card = { dataset: { placement: "visible" } }; popup.schedulePlacement = vi.fn();
    popup.failed("analysis", "invalid", "[analysis detail]"); popup.failed("translation", "temporary", "[old translation detail]");
    popup.translated("Recovered translation.");
    popup.translated("Recovered translation.", true);
    expect(popup.schedulePlacement).not.toHaveBeenCalled();
    expect(popup.position).not.toHaveBeenCalled();
    expect(popup.copyText()).toContain("[analysis detail]"); expect(popup.copyText()).toContain("Recovered translation.");
    expect(popup.copyText()).not.toContain("[old translation detail]");
  });
});

describe("content-sized selection popup placement", () => {
  it("does not turn padding left after a failed placement into a visible unreadable sliver", () => {
    let obstacles: ScreenRect[] = [{ left: 12, top: 40, right: 228, bottom: 98 }];
    const style: Record<string, string> = {}, dataset: Record<string, string> = {};
    const card = { style, dataset, getBoundingClientRect: () => ({
      width: Math.max(22, Math.min(120, Number.parseFloat(style.maxWidth || "120"))),
      height: Math.max(16, Math.min(60, Number.parseFloat(style.maxHeight || "60")))
    }) };
    const popup = Object.assign(Object.create(SelectionPopup.prototype), {
      card, disposed: false, obstacles: () => obstacles,
      selection: { kind: "word", window: { innerWidth: 240, innerHeight: 110 }, anchor: { left: 100, top: 20, right: 120, bottom: 35 } }
    });
    popup.position();
    expect(style.visibility).toBe("hidden"); expect(dataset.placement).toBe("blocked");
    expect(card.getBoundingClientRect().width).toBeGreaterThan(22);
    expect(card.getBoundingClientRect().height).toBeGreaterThan(16);
    obstacles = []; popup.position();
    expect(style.visibility).toBe("visible"); expect(dataset.placement).toBe("visible");
    expect(card.getBoundingClientRect().width).toBeGreaterThanOrEqual(72);
    expect(card.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
  });

  it("observes intrinsic native-toolbar and iframe size changes and releases removed targets", () => {
    const body = {}, nativeView = { parentElement: body }, toolbar = { parentElement: nativeView };
    let popups = [toolbar];
    const outer = { document: { querySelectorAll: () => popups }, frameElement: null };
    const frame = { ownerDocument: { defaultView: outer }, parentElement: body };
    const content = { document: { querySelectorAll: () => [] }, frameElement: frame };
    const card = { className: "l4r-selection-popup" }, resize = { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
    const root = { remove: vi.fn() };
    const popup = Object.assign(Object.create(SelectionPopup.prototype), {
      card, root, selection: { window: content }, disposed: false, frame: 0, observers: [], resizeObserver: resize, resizeTargets: new Set()
    });
    popup.observeResizes();
    const observed = new Set(resize.observe.mock.calls.map(([target]) => target));
    for (const target of [toolbar, nativeView, frame, body]) expect(observed.has(target)).toBe(true);
    expect(observed.has(card)).toBe(false);
    popups = []; popup.observeResizes();
    expect(resize.unobserve).toHaveBeenCalledWith(toolbar);
    expect(resize.unobserve).toHaveBeenCalledWith(nativeView);
    popup.dispose(); expect(resize.disconnect).toHaveBeenCalledOnce(); expect(popup.resizeTargets.size).toBe(0);
  });
});

it("1.3.1/5 — paragraph annotations preserve role ownership and colour under reordering and repetition", () => {
  fc.assert(fc.property(fc.array(fc.constantFrom("背景", "问题", "证据", "论点", "补充", "constructor", "结论", "论据"),
    { minLength: 1, maxLength: 14 }), roles => {
    const doc = { createElementNS: () => new NodeStub(doc) }, analysis = new NodeStub(doc);
    const blocks = roles.map((role, i) => ({ text: "Sentence " + i + ".", role, meaning: "M" + i }));
    const popup = Object.assign(Object.create(SelectionPopup.prototype), { disposed: false, root: { ownerDocument: doc }, source: new NodeStub(doc),
      analysis, translation: new NodeStub(doc), selection: { kind: "paragraph", text: blocks.map(b => b.text).join(" "), fragments: [] }, position: vi.fn() });
    popup.analyzed({ summary: "", blocks, sentences: blocks.map(b => ({ text: b.text, blocks: [b] })) });
    const rendered = analysis.all().filter(node => node.className === "l4r-analysis-block");
    const pairs = rendered.map(b => [b.dataset.role, b.properties["--l4r-role-hue"]] as const);
    expect(pairs.map(([role]) => role)).toEqual(roles);
    const colours = new Map(pairs);
    expect(new Set(colours.values()).size).toBe(new Set(roles).size);
    for (const [role, hue] of pairs) expect(hue).toBe(colours.get(role));
    for (const b of blocks) expect(popup.copyText()).toContain(b.role + "：" + b.meaning);
  }), cases(30));
});
