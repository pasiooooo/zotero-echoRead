import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoteroAdapter } from "../src/zotero-adapter";
import { buildDocument } from "../src/document";

describe("visible start selection", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("maps nested Zotero 11 spans with leaf block refs and keeps fallback boxes out of word highlights", async () => {
    vi.stubGlobal("Cu", { waiveXrays: (value: unknown) => value, cloneInto: (value: unknown) => structuredClone(value) });
    const anchor = { pageRects: [[3, 10, 20, 90, 40]] };
    const structure = { content: [{ content: [{ anchor, content: [
      { text: "The pressure", anchor: { textMap: "mapped" } }, { text: " increases." }
    ] }] }] };
    const map = vi.fn(([span]) => {
      expect(span.blockRef).toEqual([0, 0]);
      expect(span.block.anchor).toEqual(anchor);
      const [pageIndex, ...rect] = span.block.anchor.pageRects[0];
      return { pageIndex, rects: [span.node.anchor?.textMap ? [span.start, 0, span.end, 1] : rect] };
    });
    const adapter = new ZoteroAdapter({ type: "pdf", itemID: 1, _internalReader: { _primaryView: { _iframeWindow: {} },
      _loadSDT: async () => ({ structure, mapper: { textNodeSpansToSourcePosition: map } }) } });
    const [sentence] = (await adapter.load()).sentences;
    expect(adapter.positions(sentence, [sentence.tokens[1].id])).toEqual([{ pageIndex: 3, rects: [[4, 0, 12, 1]] }]);
    expect(map.mock.calls[0][0][0].ref).toEqual([0, 0, 0]);
    expect(adapter.positions(sentence, [sentence.tokens[2].id])).toEqual([]);
    expect(adapter.positions(sentence).at(-1)).toEqual({ pageIndex: 3, rects: [[10, 20, 90, 40]] });
  });
  it("does not map every previous page when starting deep inside a PDF", () => {
    const model = buildDocument({ content: Array.from({ length: 100 }, (_, i) => ({ content: [{ text: `Page ${i} contains a sentence.` }] })) }, "doc");
    const positions = vi.fn(() => []);
    const adapter = new ZoteroAdapter({});
    Object.assign(adapter, {
      model, view: {}, positions,
      blockPages: new Map(Array.from({ length: 100 }, (_, i) => [i, new Set([i])])),
      window: { innerWidth: 1000, innerHeight: 800, PDFViewerApplication: { pdfViewer: { _getVisiblePages: () => ({ views: [{ id: 91 }] }) } } },
      screenRects: () => [{ left: 0, right: 100, top: 100, bottom: 120 }]
    });
    expect(adapter.startIndex()).toBe(90);
    expect(positions).toHaveBeenCalledTimes(1);
  });
  it("drops destroyed page DOM and remaps using the replacement page and viewport", () => {
    vi.stubGlobal("Cu", { waiveXrays: (v: unknown) => v, cloneInto: (v: unknown) => v });
    let page: any = { div: { isConnected: false } };
    const adapter = new ZoteroAdapter({});
    adapter.window = { PDFViewerApplication: { pdfViewer: { getPageView: () => page } } } as unknown as Window;
    const positions = [{ pageIndex: 0, rects: [[1, 2, 4, 6] as [number, number, number, number]] }];
    expect(adapter.screenRects(positions)).toEqual([]);
    page = { div: { isConnected: true, querySelector: () => null, getBoundingClientRect: () => ({ left: 100, top: 50, width: 200, height: 200 }) },
      viewport: { width: 100, height: 100, convertToViewportRectangle: (rect: unknown) => rect } };
    expect(adapter.screenRects(positions)).toEqual([{ left: 102, top: 54, right: 108, bottom: 62 }]);
  });
});

describe("double-click source geometry", () => {
  it("locates the sentence under a PDF canvas click even when native text selection is missing or stale", () => {
    const model = buildDocument({ content: [{ content: [{ text: "First sentence. Second sentence." }] }] }, "click");
    const adapter = new ZoteroAdapter({});
    Object.assign(adapter, {
      model, view: { getSelectionPosition: () => undefined },
      positions: (s: { id: string }) => [{ id: s.id }],
      screenRects: (positions: { id: string }[]) => [{ left: 100, right: 300,
        top: positions[0].id === model.sentences[0].id ? 100 : 130,
        bottom: positions[0].id === model.sentences[0].id ? 120 : 150 }],
      window: { innerWidth: 800, innerHeight: 600 }
    });
    expect((adapter as any).indexAtPoint(150, 140)).toBe(1);
    expect((adapter as any).indexAtPoint(450, 140)).toBeUndefined();
    expect((adapter as any).indexAtPoint(150, 126)).toBeUndefined();
  });
  it("does not resolve ambiguous whole-block rectangles using a stale selection", () => {
    const model = buildDocument({ content: [{ content: [{ text: "First sentence. Second sentence." }] }] }, "ambiguous");
    const adapter = new ZoteroAdapter({});
    Object.assign(adapter, { model, positions: () => [],
      screenRects: () => [{ left: 100, right: 300, top: 100, bottom: 180 }],
      selectionIndex: () => 0, window: { innerWidth: 800, innerHeight: 600 } });
    expect(adapter.indexAtPoint(150, 155)).toBeUndefined();
  });
});

describe("native PDF selection", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("releases a panel gesture in its originating split while preserving PDF ranges and playback view", () => {
    vi.stubGlobal("Cu", { waiveXrays: (value: unknown) => value });
    const primary = {}, secondary = {}, ranges = [{ text: "Selected source.", collapsed: false }];
    const primaryView = { _iframeWindow: primary, _clearPointerAction: vi.fn() };
    const secondaryView = { _iframeWindow: secondary, _selectionRanges: ranges, _pointerDownTriggered: true,
      _clearPointerAction: vi.fn(function (this: { _pointerDownTriggered: boolean }) { this._pointerDownTriggered = false; }) };
    const adapter = new ZoteroAdapter({});
    Object.assign(adapter, { view: primaryView, window: primary, inner: { _primaryView: primaryView, _secondaryView: secondaryView } });
    adapter.releasePanelPointer(secondary as Window);
    expect(secondaryView._pointerDownTriggered).toBe(false); expect(secondaryView._selectionRanges).toBe(ranges);
    expect(primaryView._clearPointerAction).not.toHaveBeenCalled(); expect(adapter.window).toBe(primary); expect(adapter.view).toBe(primaryView);
  });
  it("maps every selected page in the originating split without moving the playback view", () => {
    vi.stubGlobal("Cu", { waiveXrays: (v: unknown) => v, cloneInto: (v: unknown) => v });
    const paragraphs = ["First page sentence.", "Second page sentence.", "Third page sentence."];
    const model = buildDocument({ content: paragraphs.map(text => ({ content: [{ text }] })) }, "pages");
    const primary = { innerWidth: 800, innerHeight: 600 }, secondary = { innerWidth: 400, innerHeight: 600 };
    const primaryView = { _iframeWindow: primary }, secondaryView = { _iframeWindow: secondary,
      _selectionRanges: [2, 0, 1].map(pageIndex => ({ pageIndex, text: paragraphs[pageIndex], collapsed: false,
        position: { pageIndex, rects: [[0, 0, 100, 20]] } })) };
    const mapper = vi.fn((position: { pageIndex: number }) => ({ start: [position.pageIndex, 0, 0], end: [position.pageIndex, 0, paragraphs[position.pageIndex].length] }));
    const adapter = new ZoteroAdapter({});
    const screenRects = vi.fn((_positions: unknown, _win: unknown) => [{ left: 10, right: 110, top: 20, bottom: 40 }]);
    Object.assign(adapter, { model, view: primaryView, window: primary, screenRects,
      inner: { _primaryView: primaryView, _secondaryView: secondaryView }, sdt: { mapper: { sourceToSDTPosition: mapper } } });
    const selected = adapter.selection(secondary as Window)!;
    expect(mapper).toHaveBeenCalledTimes(3);
    expect(selected.text).toBe(paragraphs.join(" "));
    expect(selected.fragments.map(fragment => fragment.sentence.id)).toEqual(model.sentences.map(sentence => sentence.id));
    expect(selected.window).toBe(secondary);
    expect(selected.selectionRects).toEqual([{ left: 10, right: 110, top: 20, bottom: 40 }]);
    expect(screenRects.mock.calls[0][1]).toBe(secondary);
    expect(adapter.window).toBe(primary); expect(adapter.view).toBe(primaryView);
  });
});

describe("native popup geometry across PDF iframe boundaries", () => {
  afterEach(() => vi.unstubAllGlobals());
  type Box = { left: number; top: number; right: number; bottom: number };
  const domBox = (rect: Box) => ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top });
  function environment(width = 800, height = 600): any {
    const win: any = { innerWidth: width, innerHeight: height, frameElement: null, native: [],
      getComputedStyle: (node: any) => node.computed || {} };
    win.document = { defaultView: win, querySelectorAll: vi.fn(() => win.native) }; return win;
  }
  function native(win: any, rect: Box, computed: Record<string, string> = {}, parent: any = null): any {
    return { ownerDocument: win.document, parentElement: parent, computed, hidden: false,
      getBoundingClientRect: () => domBox(rect), getClientRects: () => [domBox(rect)] };
  }
  function frame(child: any, parent: any, rect: Box, dimensions: Record<string, number> = {}): void {
    child.frameElement = { ownerDocument: parent.document, getBoundingClientRect: () => domBox(rect),
      clientLeft: 0, clientTop: 0, clientWidth: child.innerWidth, clientHeight: child.innerHeight,
      offsetWidth: child.innerWidth, offsetHeight: child.innerHeight, ...dimensions };
  }
  function adapter(win: any): ZoteroAdapter {
    vi.stubGlobal("Cu", { waiveXrays: (value: unknown) => value });
    const value = new ZoteroAdapter({}); value.window = win; return value;
  }

  it("subtracts outer reader toolbar/sidebar offsets from the actual native popup bounds", () => {
    const outer = environment(1200, 800), pdf = environment(800, 600);
    frame(pdf, outer, { left: 180, top: 41, right: 980, bottom: 641 });
    outer.native = [native(outer, { left: 200, top: 100, right: 420, bottom: 145 })];
    expect(adapter(pdf).selectionObstacles()).toEqual([{ left: 20, top: 59, right: 240, bottom: 104 }]);
    expect(outer.document.querySelectorAll).toHaveBeenCalledWith(".view-popup");
  });

  it.each([
    { frameRect: { left: 650, top: 41, right: 1050, bottom: 641 }, popup: { left: 700, top: 200, right: 920, bottom: 245 }, expected: { left: 50, top: 159, right: 270, bottom: 204 }, width: 400, height: 600 },
    { frameRect: { left: 120, top: 400, right: 1020, bottom: 750 }, popup: { left: 200, top: 450, right: 420, bottom: 495 }, expected: { left: 80, top: 50, right: 300, bottom: 95 }, width: 900, height: 350 }
  ])("maps the originating horizontal or vertical secondary split using its own frame", ({ frameRect, popup, expected, width, height }) => {
    const outer = environment(1200, 800), pdf = environment(width, height);
    frame(pdf, outer, frameRect); outer.native = [native(outer, popup)];
    expect(adapter(pdf).selectionObstacles(pdf)).toEqual([expected]);
  });

  it("inverts CSS scaling and iframe borders rather than assuming unscaled screen pixels", () => {
    const outer = environment(1200, 800), pdf = environment(400, 300);
    frame(pdf, outer, { left: 100, top: 50, right: 908, bottom: 658 }, { clientLeft: 2, clientTop: 2, offsetWidth: 404, offsetHeight: 304 });
    outer.native = [native(outer, { left: 304, top: 154, right: 504, bottom: 194 })];
    expect(adapter(pdf).selectionObstacles()).toEqual([{ left: 100, top: 50, right: 200, bottom: 70 }]);
  });

  it("composes nested iframe transforms when the reader is itself embedded", () => {
    const outer = environment(2000, 1400), reader = environment(800, 600), pdf = environment(400, 300);
    frame(reader, outer, { left: 100, top: 50, right: 1700, bottom: 1250 });
    frame(pdf, reader, { left: 30, top: 20, right: 430, bottom: 320 });
    outer.native = [native(outer, { left: 500, top: 290, right: 700, bottom: 370 })];
    expect(adapter(pdf).selectionObstacles()).toEqual([{ left: 170, top: 100, right: 270, bottom: 140 }]);
  });

  it("clips native popups to their overflow ancestors before testing the other split's viewport", () => {
    const outer = environment(1200, 800), pdf = environment(500, 600);
    frame(pdf, outer, { left: 100, top: 50, right: 600, bottom: 650 });
    const secondary = native(outer, { left: 600, top: 50, right: 1100, bottom: 650 }, { overflow: "hidden" });
    const primary = native(outer, { left: 200, top: 100, right: 360, bottom: 170 }, { overflowX: "hidden", overflowY: "hidden" });
    outer.native = [native(outer, { left: 550, top: 80, right: 750, bottom: 130 }, {}, secondary),
      native(outer, { left: 180, top: 80, right: 400, bottom: 180 }, {}, primary)];
    expect(adapter(pdf).selectionObstacles()).toEqual([{ left: 100, top: 50, right: 260, bottom: 120 }]);
  });

  it("ignores hidden, transparent, empty and offscreen native elements without mutating them", () => {
    const pdf = environment(), rect = { left: 100, top: 100, right: 300, bottom: 145 };
    const hidden = native(pdf, rect); hidden.hidden = true;
    const detached = native(pdf, rect); detached.isConnected = false;
    const transparentParent = native(pdf, rect, { opacity: "0" });
    pdf.native = [hidden, detached, native(pdf, rect, { display: "none" }), native(pdf, rect, { visibility: "hidden" }),
      native(pdf, rect, {}, transparentParent), native(pdf, { ...rect, right: rect.left }),
      native(pdf, { left: 900, top: 100, right: 1100, bottom: 150 }), native(pdf, rect)];
    expect(adapter(pdf).selectionObstacles()).toEqual([rect]); expect(hidden.hidden).toBe(true);
  });

  it("reads native appearance and reflow live and safely ignores a detached frame", () => {
    const outer = environment(1200, 800), pdf = environment(800, 600), value = adapter(pdf);
    frame(pdf, outer, { left: 100, top: 50, right: 900, bottom: 650 });
    expect(value.selectionObstacles()).toEqual([]);
    outer.native = [native(outer, { left: 200, top: 100, right: 420, bottom: 145 })];
    expect(value.selectionObstacles()).toEqual([{ left: 100, top: 50, right: 320, bottom: 95 }]);
    outer.native = [native(outer, { left: 200, top: 180, right: 460, bottom: 250 })];
    expect(value.selectionObstacles()).toEqual([{ left: 100, top: 130, right: 360, bottom: 200 }]);
    pdf.frameElement.getBoundingClientRect = () => domBox({ left: 100, top: 50, right: 100, bottom: 50 });
    expect(value.selectionObstacles()).toEqual([]);
  });
});
