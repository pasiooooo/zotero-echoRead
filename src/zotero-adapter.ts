// SPDX-License-Identifier: AGPL-3.0-only
import { buildDocument, sourceSpans } from "./document";
import type { SourceNode } from "./source-units";
import { Lru } from "./engine";
import { mappedSelection, sourceCandidateIndices, type MappedSelectionRange, type TextSelection } from "./selection-model";
import type { WordTarget } from "./selection-navigation";
import type { DocumentModel, Rect, SentenceRef, SourcePosition, Structure } from "./types";

export interface ScreenRect { left: number; top: number; right: number; bottom: number }
export interface ReaderSelection extends TextSelection { window: Window; anchor: ScreenRect; selectionRects?: ScreenRect[]; markSelection?: boolean }

const realRect = (rect: ScreenRect) => [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)
  && rect.right > rect.left && rect.bottom > rect.top;
function visibleNativeRect(element: Element): ScreenRect | undefined {
  if (element.isConnected === false) return;
  const view = element.ownerDocument.defaultView;
  const box = element.getBoundingClientRect();
  let rect: ScreenRect = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  if (!realRect(rect) || element.getClientRects?.().length === 0) return;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = view?.getComputedStyle?.(node);
    if ((node as HTMLElement).hidden || style?.display === "none" || style?.contentVisibility === "hidden"
      || style?.opacity === "0" || node === element && ["hidden", "collapse"].includes(style?.visibility || "")) return;
    if (node === element || !style) continue;
    const clipX = /^(?:hidden|clip|scroll|auto)$/u.test(style.overflowX || style.overflow);
    const clipY = /^(?:hidden|clip|scroll|auto)$/u.test(style.overflowY || style.overflow);
    if (!clipX && !clipY) continue;
    const clip = node.getBoundingClientRect();
    rect = { left: clipX ? Math.max(rect.left, clip.left) : rect.left, right: clipX ? Math.min(rect.right, clip.right) : rect.right,
      top: clipY ? Math.max(rect.top, clip.top) : rect.top, bottom: clipY ? Math.min(rect.bottom, clip.bottom) : rect.bottom };
    if (!realRect(rect)) return;
  }
  return rect;
}

export class ZoteroAdapter {
  model?: DocumentModel;
  private inner: any;
  private sdt: any;
  private positionsCache = new Lru<SourcePosition[]>(256);
  private pageIndex?: { model: DocumentModel; pages: Map<number, number[]> };
  private blockPages = new Map<number, Set<number>>();
  view: any;
  window!: Window;
  constructor(public reader: any) {}
  async load(): Promise<DocumentModel> {
    await this.reader._initPromise;
    if (this.reader.type !== "pdf") throw new Error("首版仅支持可提取文字的 PDF。");
    this.inner = Cu.waiveXrays(this.reader._internalReader);
    this.sdt = Cu.waiveXrays(await this.inner._loadSDT());
    if (!this.sdt?.mapper?.textNodeSpansToSourcePosition) throw new Error("当前文档无法生成 SDT 定位数据，或 Zotero 版本不兼容。");
    this.view = this.inner._lastView || this.inner._primaryView;
    this.window = Cu.waiveXrays(this.view._iframeWindow);
    // Work on our own snapshot; never mutate Zotero's cached structure or links.
    const snapshot: Structure = JSON.parse(JSON.stringify(this.sdt.structure));
    this.blockPages.clear(); this.positionsCache.clear();
    snapshot.content.forEach((block, index) => {
      this.blockPages.set(index, new Set((block.anchor?.pageRects || []).map(rect => rect[0])));
    });
    this.model = buildDocument(snapshot, String(this.reader.itemID));
    if (!this.model.sentences.length) throw new Error("未找到可朗读正文。扫描件或复杂版式不在首版支持范围。");
    return this.model;
  }
  /** Only index source membership. Page rectangles depend on the active view and zoom. */
  private visible(model: DocumentModel, useCurrent = false): Iterable<number> {
    const viewer = (this.window as any).PDFViewerApplication?.pdfViewer;
    const views = viewer?._getVisiblePages?.()?.views;
    const visible: number[] = views?.map((p: any) => p.id - 1) ?? (useCurrent && viewer?.currentPageNumber ? [viewer.currentPageNumber - 1] : []);
    if (!visible.length || !this.blockPages.size) return model.sentences.keys();
    if (this.pageIndex?.model !== model) {
      const pages = new Map<number, number[]>();
      model.sentences.forEach(({ units }, index) => {
        let previous: number | undefined;
        const add = (source: SourceNode) => {
          const block = source.ref[0];
          if (block === previous) return;
          previous = block;
          const known = this.blockPages.get(block);
          for (const page of known?.size ? known : [-1]) {
            const list = pages.get(page);
            if (!list) pages.set(page, [index]);
            else if (list.at(-1) !== index) list.push(index);
          }
        };
        const single = units.sourceCount === 1 && units.firstSource();
        if (single) add(single);
        else units.forEachSource(add);
      });
      this.pageIndex = { model, pages };
    }
    const { pages } = this.pageIndex;
    if (visible.length === 1 && !pages.has(-1)) return pages.get(visible[0]) ?? [];
    // Include unknown pages and deduplicate linked sentences in reading order.
    return [...new Set([...visible, -1].flatMap(page => pages.get(page) ?? []))].sort((a, b) => a - b);
  }
  startIndex(): number {
    const model = this.model;
    if (!model) return 0;
    const selected = this.selectionIndex();
    if (selected !== undefined) return selected;
    for (const i of this.visible(model, true)) {
      if (this.screenRects(this.positions(model.sentences[i])).some(r =>
        r.bottom > 0 && r.top < this.window.innerHeight && r.right > 0 && r.left < this.window.innerWidth)) return i;
    }
    return 0;
  }
  readerWindows(): Window[] {
    return [...new Set([this.reader._iframeWindow, this.window,
      this.inner?._primaryView?._iframeWindow, this.inner?._secondaryView?._iframeWindow]
      .filter(Boolean).map(win => Cu.waiveXrays(win)))];
  }
  ensureView(): boolean {
    const views = [this.inner?._primaryView, this.inner?._secondaryView].filter(view => view?._iframeWindow);
    if (views.includes(this.view)) return false;
    return !!views.length && this.useView(Cu.waiveXrays(views[0]._iframeWindow));
  }
  useView(win: Window): boolean {
    win = Cu.waiveXrays(win);
    const view = [this.inner?._primaryView, this.inner?._secondaryView].find(view =>
      view?._iframeWindow && Cu.waiveXrays(view._iframeWindow) === win);
    if (!view || this.view === view) return false;
    this.view = view; this.window = win;
    return true;
  }
  indexAtPoint(x: number, y: number): number | undefined {
    if (!this.model || !Number.isFinite(x) || !Number.isFinite(y)
      || x < 0 || y < 0 || x >= this.window.innerWidth || y >= this.window.innerHeight) return;
    let hit: number | undefined;
    for (const index of this.visible(this.model)) {
      if (this.screenRects(this.positions(this.model.sentences[index])).some(rect =>
        x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) {
        if (hit !== undefined) return; // Overlapping fallback boxes are ambiguous.
        hit = index;
      }
    }
    return hit;
  }
  selectionIndex(): number | undefined {
    if (!this.model) return;
    try {
      const selection = this.view.getSelectionPosition?.();
      if (selection) {
        const position = Cu.waiveXrays(this.sdt.mapper.sourceToSDTPosition(Cu.cloneInto(selection, this.reader._iframeWindow)));
        if (position?.start) {
          const ref = [...position.start].slice(0, -1);
          const offset = position.start.at(-1);
          if (!Number.isInteger(offset)) return;
          const candidates = sourceCandidateIndices(this.model, [{ start: [...ref, offset], end: [...ref, offset + 1] }]);
          const index = candidates.find(i => this.model!.sentences[i].units.someSource((source, start, end) => source.ref.length === ref.length
            && source.ref.every((part, n) => part === ref[n]) && start <= offset && end > offset));
          if (index !== undefined) return index;
        }
      }
    } catch { /* A transient native selection during pointerup must not break navigation. */ }
  }
  selection(win: Window = this.window): ReaderSelection | undefined {
    if (!this.model) return;
    win = Cu.waiveXrays(win);
    const view = this.selectionView(win);
    if (!view) return;
    try {
      // Desktop Zotero uses its own PDF character ranges, not DOM Selection.
      // Map every selected page independently: getSelectionPosition truncates
      // cross-page selections after the second page.
      const ranges = [...(Cu.waiveXrays(view._selectionRanges) || [])]
        .filter((range: any) => !range.collapsed && typeof range.text === "string" && range.text.trim())
        .sort((a: any, b: any) => a.pageIndex - b.pageIndex);
      const positions: SourcePosition[] = ranges.map((range: any) => range.position).filter(Boolean);
      const text = ranges.map((range: any) => range.text).join("\n");
      if (!text || !positions.length) return;
      const mapped: MappedSelectionRange[] = [];
      for (const position of positions) {
        try {
          const result = Cu.waiveXrays(this.sdt.mapper.sourceToSDTPosition(Cu.cloneInto(position, this.reader._iframeWindow)));
          if (result?.start && result?.end) mapped.push({ start: [...result.start], end: [...result.end] });
        } catch { /* Selection translation remains available without a source map. */ }
      }
      const selected = mappedSelection(this.model, mapped, text);
      if (!selected) return;
      const rects = this.screenRects(positions, win).filter(rect =>
        rect.bottom > 0 && rect.top < win.innerHeight && rect.right > 0 && rect.left < win.innerWidth);
      const anchor = rects.at(-1);
      if (!anchor) return;
      return { ...selected, window: win, anchor, selectionRects: rects };
    } catch { /* Native ranges can be replaced while a PDF page is being rebuilt. */ }
  }
  /** Move only the transient selection in the PDF pane that received the
   * original drag. Use canonical token spans, never a text search. */
  async selectWord(win: Window, target: WordTarget, current: () => boolean): Promise<ReaderSelection | undefined> {
    const view = this.selectionView(win);
    if (!view || !current()) return;
    const { sentence, start, end, ids } = target;
    const text = sentence.text.slice(start, end);
    const positions = this.positions(sentence, ids);
    if (!positions.length) return;
    const visible = () => this.screenRects(positions, win).filter(r => realRect(r) &&
      r.bottom > 0 && r.top < win.innerHeight && r.right > 0 && r.left < win.innerWidth);
    let rects = visible();
    if (!rects.length || rects.some(r => r.top < 0 || r.bottom > win.innerHeight)) {
      const options = Cu.cloneInto({ ifNeeded: true, block: "center", behavior: "instant", skipHistory: true }, this.reader._iframeWindow);
      view.navigateToPosition(Cu.cloneInto(positions[0], this.reader._iframeWindow), options);
      // Wait for the viewer's own scroll events and recycled page canvases.
      for (let i = 0; i < 12 && current(); i++) {
        await new Promise<void>(resolve => win.setTimeout(resolve, i ? 35 : 45));
        rects = visible();
        if (rects.length) break;
      }
    }
    const anchor = rects.at(-1);
    if (!anchor || !current() || this.selectionView(win) !== view) return;
    const native = this.selectRanges(view, positions, text);
    return { text, kind: "word", fragments: [{ sentence, start, end }], window: win, anchor,
      selectionRects: rects, markSelection: !native };
  }

  private selectionView(win: Window) {
    return [this.inner?._primaryView, this.inner?._secondaryView, this.view].find(view =>
      view?._iframeWindow && Cu.waiveXrays(view._iframeWindow) === Cu.waiveXrays(win));
  }

  private selectRanges(view: any, positions: SourcePosition[], text: string): boolean {
    // Zotero's selection popup and copy action need character offsets as
    // well as rectangles. Only install a range if the page text agrees.
    // On other reader versions the overlay still marks the exact spans.
    try {
      view.clearSelection?.();
      const pageIndex = positions[0].pageIndex, page = view._pdfPages?.[pageIndex];
      if (!view._setSelectionRanges || !page?.chars?.length ||
        positions.some(p => p.pageIndex !== pageIndex || p.nextPageRects?.length)) return false;
      const rects = positions.flatMap(p => p.rects);
      let start = -1, end = 0;
      for (let i = 0; i < page.chars.length; i++) {
        const [x1, y1, x2, y2] = page.chars[i].rect;
        const x = (x1 + x2) / 2, y = (y1 + y2) / 2;
        if (!rects.some(([l, b, r, t]) => x >= l && x <= r && y >= b && y <= t)) continue;
        if (start < 0) start = i;
        end = i + 1;
      }
      if (start < 0) return false;
      const selected = page.chars.slice(start, end).map((char: { c: string }) => char.c).join("");
      const compact = (s: string) => s.normalize("NFKC").replace(/[\s\u00ad\u200b]/gu, "");
      if (compact(text) !== compact(selected)) return false;
      const top = Math.max(0, Math.floor(page.viewBox[3] - page.viewBox[1] - rects[0][3]));
      const sortIndex = [pageIndex, start, top].map((n, i) => String(n).padStart(i === 1 ? 6 : 5, "0")).join("|");
      view._setSelectionRanges(Cu.cloneInto([{ position: { pageIndex, rects }, text, anchor: true, head: true,
        anchorOffset: start, headOffset: end, sortIndex }], this.reader._iframeWindow));
      return true;
    } catch { return false; }
    finally { try { view._render?.(); } catch { /* reader closed */ } }
  }
  releasePanelPointer(win: Window): void {
    win = Cu.waiveXrays(win);
    const view = this.selectionView(win);
    // Zotero's PDF capture listener runs before plugin listeners on the same
    // window. Release its transient pointer state without clearing PDF ranges.
    view?._clearPointerAction?.();
  }
  selectionObstacles(win: Window = this.window): ScreenRect[] {
    win = Cu.waiveXrays(win);
    const result: ScreenRect[] = [], visited = new Set<Window>();
    let current: Window | undefined = win, sx = 1, sy = 1, tx = 0, ty = 0;
    // Native selection popups are in the outer React reader document, above the
    // PDF iframe's stacking context. Read real DOM boxes in either document and
    // invert each frame transform; split offsets and CSS scale are already in it.
    for (let depth = 0; current && depth < 8 && !visited.has(current); depth++) {
      visited.add(current);
      try {
        for (const element of current.document.querySelectorAll(".view-popup")) {
          const rect = visibleNativeRect(element);
          if (!rect) continue;
          const mapped = { left: Math.max(0, rect.left * sx + tx), top: Math.max(0, rect.top * sy + ty),
            right: Math.min(win.innerWidth, rect.right * sx + tx), bottom: Math.min(win.innerHeight, rect.bottom * sy + ty) };
          if (realRect(mapped)) result.push(mapped);
        }
        const frame = current.frameElement as HTMLElement | null;
        const parent = frame?.ownerDocument.defaultView;
        if (!frame || !parent) break;
        const box = frame.getBoundingClientRect();
        const borderX = frame.clientLeft || 0, borderY = frame.clientTop || 0;
        const outerScaleX = frame.offsetWidth > 0 ? box.width / frame.offsetWidth : 1;
        const outerScaleY = frame.offsetHeight > 0 ? box.height / frame.offsetHeight : 1;
        const contentWidth = frame.clientWidth > 0 ? frame.clientWidth * outerScaleX : box.width - borderX * outerScaleX * 2;
        const contentHeight = frame.clientHeight > 0 ? frame.clientHeight * outerScaleY : box.height - borderY * outerScaleY * 2;
        const scaleX = contentWidth / current.innerWidth, scaleY = contentHeight / current.innerHeight;
        if (![scaleX, scaleY].every(value => Number.isFinite(value) && value > 0)) break;
        sx /= scaleX; sy /= scaleY;
        tx -= (box.left + borderX * outerScaleX) * sx; ty -= (box.top + borderY * outerScaleY) * sy;
        current = Cu.waiveXrays(parent);
      } catch { break; /* A destroyed or inaccessible frame has no reliable outer geometry. */ }
    }
    return result;
  }
  positions(sentence: SentenceRef, tokenIds?: string[]): SourcePosition[] {
    if (tokenIds && !tokenIds.length) return [];
    const key = JSON.stringify([sentence.id, tokenIds]);
    const cached = this.positionsCache.get(key);
    if (cached) return cached;
    const spans = sourceSpans(sentence, tokenIds);
    // The native mapper otherwise falls back to whole-block boxes: not word precision.
    if (tokenIds && spans.some(span => !span.node.anchor?.textMap)) return [];
    const results: SourcePosition[] = [];
    for (const span of spans) {
      // Zotero 11 expects the containing leaf block, not just a text node.
      // Keep nested paths intact and clone only the fallback geometry, not siblings.
      const blockRef = span.ref.slice(0, -1);
      let block = this.sdt.structure;
      for (const index of blockRef) block = block?.content?.[index];
      const nativeSpan = { ...span, blockRef, block: { anchor: block?.anchor } };
      const result = Cu.waiveXrays(this.sdt.mapper.textNodeSpansToSourcePosition(
        Cu.cloneInto([nativeSpan], this.reader._iframeWindow)));
      if (result?.rects?.length) results.push(JSON.parse(JSON.stringify(result)));
    }
    this.positionsCache.set(key, results);
    return results;
  }
  screenRects(positions: SourcePosition[], win: Window = this.window): ScreenRect[] {
    const app = (win as any).PDFViewerApplication;
    const output: ScreenRect[] = [];
    if (!app?.pdfViewer) return output;
    const add = (pageIndex: number, rects: Rect[]) => {
      const page = app.pdfViewer.getPageView(pageIndex);
      if (!page?.div?.isConnected || !page.viewport) return;
      const box = (page.div.querySelector(".canvasWrapper") || page.div).getBoundingClientRect();
      const sx = box.width / page.viewport.width;
      const sy = box.height / page.viewport.height;
      for (const rect of rects) {
        const values = Cu.waiveXrays(page.viewport.convertToViewportRectangle(Cu.cloneInto(rect, win)));
        output.push({ left: box.left + Math.min(values[0], values[2]) * sx,
          top: box.top + Math.min(values[1], values[3]) * sy,
          right: box.left + Math.max(values[0], values[2]) * sx,
          bottom: box.top + Math.max(values[1], values[3]) * sy });
      }
    };
    for (const position of positions) {
      add(position.pageIndex, position.rects);
      if (position.nextPageRects) add(position.pageIndex + 1, position.nextPageRects);
    }
    return output;
  }
  follow(sentence: SentenceRef): void {
    const position = this.positions(sentence)[0];
    if (!position) return;
    const options = Cu.cloneInto({ ifNeeded: true, block: "center", behavior: "instant", skipHistory: true }, this.reader._iframeWindow);
    // Direct navigation avoids the native transient highlight and read-aloud state.
    this.view.navigateToPosition(Cu.cloneInto(position, this.reader._iframeWindow), options);
  }
}
