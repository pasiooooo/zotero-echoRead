// SPDX-License-Identifier: AGPL-3.0-only
// Three-line analysis tokens follow zotero-ai-sidebar's analysis presentation;
// attribution and the inspected source revision are recorded in THIRD_PARTY.md.
import { groupAnalysisSentences, type AnalysisBlock, type SelectionAnalysis } from "./selection-analysis";
import { lookupDefinition } from "./dictionary";
import { DictionaryView } from "./dictionary-view";
import type { PronunciationDictionary } from "./types";
import { PLUGIN_NAME } from "./branding";
import type { PronunciationStatus } from "./selection-speech";
import { isComplete, normalizeSelectionText } from "./selection-model";
import type { ReaderSelection, ScreenRect } from "./zotero-adapter";
import { html, iconButton, installStyle, setButtonIcon } from "./ui";
import { placeSelectionPopup } from "./selection-placement";
import { SELECTION_POPUP_STYLE } from "./selection-popup-style";

const tones: Record<string, string> = {
  主语: "subject", 谓语: "predicate", 系动词: "predicate", 宾语: "object", 表语: "object",
  定语: "modifier", 补语: "complement", 同位语: "apposition", 标点: "punctuation",
  观点: "subject", 论据: "predicate", 方法: "predicate", 结果: "object", 转折: "object",
  问题: "modifier", 限制: "complement", 结论: "apposition"
};
const paragraphHues: Record<string, number> = {
  背景: 215, 问题: 20, 目的: 185, 观点: 245, 论据: 140, 方法: 95,
  结果: 45, 解释: 275, 转折: 320, 限制: 355, 结论: 165, 过渡: 65
};

/** The displayed role owns its colour; unknown roles also receive distinct hues. */
function paragraphColours(blocks: AnalysisBlock[]): Map<string, number> {
  const colours = new Map<string, number>(), used = new Set(Object.values(paragraphHues));
  const distance = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  for (const role of [...new Set(blocks.map(block => block.role))].sort()) {
    if (role === "片段") continue;
    if (Object.hasOwn(paragraphHues, role)) { colours.set(role, paragraphHues[role]); continue; }
    let hash = 2166136261;
    for (const char of role) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
    let hue = (hash >>> 0) % 360;
    for (let attempt = 0; attempt < 360 && [...used].some(other => distance(hue, other) < 8); attempt++) hue = (hue + 29) % 360;
    // If a very large role vocabulary exhausts separated hues, still avoid
    // assigning the exact same colour to two different visible prefixes.
    while (used.has(hue)) hue = (hue + 29) % 360;
    used.add(hue); colours.set(role, hue);
  }
  return colours;
}

export class SelectionPopup {
  readonly root: HTMLDivElement;
  private card: HTMLElement;
  private source: HTMLElement;
  private dictionary?: DictionaryView;
  private dictionaryDarkMode = true;
  private closeButtonRow: HTMLElement;
  private translation: HTMLElement;
  private analysis: HTMLElement;
  private retry: HTMLButtonElement;
  private speechButton?: HTMLButtonElement;
  private speechStatus?: HTMLElement;
  voiceSource = "";
  onWordKey?: (event: KeyboardEvent) => void;
  private marks?: HTMLElement;
  private analysisCopy = "";
  private translationCopy = "";
  private diagnosticCopy: Partial<Record<"analysis" | "translation", string>> = {};
  private observers: MutationObserver[] = [];
  private resizeObserver?: ResizeObserver;
  private resizeTargets = new Set<Element>();
  private frame = 0;
  private disposed = false;
  constructor(readonly selection: ReaderSelection, private close: () => void, retry: () => void,
    private obstacles: () => ScreenRect[] = () => [], speech?: { replay(): void }, translated = true) {
    const doc = selection.window.document;
    installStyle(doc);
    this.root = html(doc, "div"); this.root.className = "l4r-layer l4r-selection-root";
    // Native Zotero captures pointerdown and cleans up on bubbling pointerup.
    // Keep that lifecycle intact even when a popup button is clicked.
    for (const type of ["click", "dblclick", "contextmenu", "pointermove", "pointerup", "mouseup"]) this.root.addEventListener(type, event => event.stopPropagation());
    this.root.addEventListener("copy", event => {
      const text = this.selectedText();
      if (text && event.clipboardData) { event.clipboardData.clearData(); event.clipboardData.setData("text/plain", text); event.preventDefault(); event.stopPropagation(); }
    });
    const style = html(doc, "style"); style.textContent = SELECTION_POPUP_STYLE; this.root.append(style);
    this.marks = html(doc, "div"); this.marks.className = "l4r-selection-marks"; this.marks.setAttribute("aria-hidden", "true"); this.root.append(this.marks);
    this.card = html(doc, "section"); this.card.className = "l4r-selection-popup"; this.card.dataset.kind = selection.kind;
    this.card.setAttribute("role", "region"); this.card.setAttribute("aria-label", `${PLUGIN_NAME} 划词翻译与解析`);
    const header = this.closeButtonRow = html(doc, "header"), title = html(doc, "span");
    title.textContent = selection.kind === "word" ? selection.text : "解析"; title.dir = "auto";
    const dismiss = iconButton(doc, "close", "关闭划词翻译", "关闭（Esc）", close); dismiss.classList.add("l4r-selection-close");
    const actions = html(doc, "div"); actions.className = "l4r-selection-actions";
    const copy = iconButton(doc, "copy", "复制面板内容", "复制面板全部内容（包含错误详情）", () => { void this.copy(this.copyText()); });
    this.source = html(doc, "div"); this.source.className = "l4r-selection-source"; this.source.textContent = selection.text; this.source.dir = "auto";
    this.source.hidden = selection.kind === "word";
    this.analysis = html(doc, "div"); this.analysis.className = "l4r-selection-analysis"; this.analysis.setAttribute("aria-live", "polite");
    if (selection.kind !== "word") { this.analysis.textContent = "解析中…"; this.analysis.setAttribute("aria-busy", "true"); }
    this.translation = html(doc, "div"); this.translation.className = "l4r-selection-translation"; this.translation.dir = "auto";
    this.translation.setAttribute("aria-live", "polite"); this.translation.setAttribute("aria-busy", "true"); this.translation.textContent = "翻译中…";
    if (!translated) { this.analysis.hidden = true; this.translation.hidden = true; }
    this.retry = iconButton(doc, "refresh", "重试", "只重试失败的翻译或分析", retry); this.retry.classList.add("l4r-selection-retry"); this.retry.hidden = true;
    if (speech) {
      this.speechButton = iconButton(doc, "volume", "朗读选区", "仅朗读选中的文本", speech.replay); this.speechButton.classList.add("l4r-selection-speech-button");
      this.speechStatus = html(doc, "span"); this.speechStatus.className = "l4r-selection-pronunciation"; this.speechStatus.setAttribute("role", "status");
      actions.append(this.speechButton); header.append(this.speechStatus);
    }
    header.prepend(title); actions.append(copy, this.retry, dismiss); header.append(actions);
    this.card.append(header, this.source, this.analysis, this.translation);
    // Keep selection marks and keyboard navigation alive on a dictionary-only
    // miss, but never mount an empty card while the local index is opening.
    if (translated || speech) this.root.append(this.card);
    doc.body.append(this.root);
    // Start the service requests before the first layout. Measure once before paint,
    // including any cached translation and pronunciation status already received.
    if (selection.markSelection) this.highlight([]);
    this.card.style.visibility = "hidden"; this.schedulePlacement(); this.observeGeometry();
  }
  async showDictionary(library: PronunciationDictionary, en: boolean, play?: (key: string) => void): Promise<void> {
    if (this.disposed || this.dictionary || this.selection.kind !== "word") return;
    const result = await lookupDefinition(library, this.selection.text);
    if (this.disposed || this.dictionary || result.state !== "found") return;
    if (!this.card.parentNode) this.root.append(this.card);
    this.card.dataset.dictionary = "true";
    this.dictionary = new DictionaryView(this.card, this.translation, library, this.selection.text, result,
      this.schedulePlacement, this.close, en, play, this.onWordKey);
    this.setDictionaryDarkMode(this.dictionaryDarkMode);
    const heading = this.closeButtonRow.firstElementChild as HTMLElement;
    heading.hidden = true;
    this.closeButtonRow.prepend(this.dictionary.toolbar);
    this.schedulePlacement();
  }
  setDictionaryDarkMode(enabled: boolean): void {
    this.dictionaryDarkMode = enabled;
    this.dictionary?.root.toggleAttribute("data-original-colors", !enabled);
  }
  contains(target: Node | null): boolean { return !!target && typeof target.nodeType === "number" && this.root.contains(target); }
  selectedText(): string {
    const local = this.dictionary?.selectedText();
    if (local) return local;
    const selection = this.selection.window.getSelection?.();
    if (!selection?.rangeCount) return "";
    const range = selection.getRangeAt(0).cloneRange();
    if (!range.intersectsNode(this.card)) return "";
    const content = this.root.ownerDocument.createRange(); content.selectNodeContents(this.card);
    if (range.compareBoundaryPoints(0, content) < 0) range.setStart(content.startContainer, content.startOffset);
    if (range.compareBoundaryPoints(2, content) > 0) range.setEnd(content.endContainer, content.endOffset);
    return range.toString();
  }
  copyText(): string {
    return ["原文\n" + this.selection.text, !this.analysis.hidden && (this.analysisCopy || this.analysis.textContent) ? "结构分析\n" + (this.analysisCopy || this.analysis.textContent) : "",
      this.dictionary?.copyText() ? "本地词典\n" + this.dictionary.copyText() : "",
      !this.translation.hidden ? "翻译\n" + (this.translationCopy || this.translation.textContent) : "", this.speechStatus?.textContent ? "发音\n" + this.speechStatus.textContent : "",
      ...Object.entries(this.diagnosticCopy || {}).filter(([, text]) => !!text).map(([part, text]) => (part === "analysis" ? "分析错误详情\n" : "翻译错误详情\n") + text)].filter(Boolean).join("\n\n");
  }
  async copy(text: string): Promise<void> {
    if (!text) return;
    if (typeof Cc !== "undefined") Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
    else await this.selection.window.navigator.clipboard.writeText(text);
  }
  handleKey(event: KeyboardEvent): boolean {
    const selected = this.selectedText(), inside = this.contains(event.target as Node) || this.contains(this.selection.window.getSelection()?.anchorNode || null) || !!selected;
    if (!inside || event.key === "Escape") return false;
    const modifier = (event.ctrlKey || event.metaKey) && !event.altKey;
    if (modifier && event.key.toLowerCase() === "c") {
      event.preventDefault(); event.stopImmediatePropagation(); void this.copy(selected || this.copyText()); return true;
    }
    if (modifier && event.key.toLowerCase() === "a") {
      const selection = this.selection.window.getSelection(), range = this.root.ownerDocument.createRange();
      range.selectNodeContents(this.card); selection?.removeAllRanges(); selection?.addRange(range); event.preventDefault();
    }
    event.stopImmediatePropagation(); return true;
  }
  highlight(rects: ScreenRect[]): void {
    if (this.disposed || !this.marks) return;
    if (!rects.length && this.selection.markSelection) rects = this.selection.selectionRects ?? [];
    this.marks.replaceChildren();
    for (const rect of rects) {
      const mark = html(this.root.ownerDocument, "div"); mark.className = "l4r-highlight l4r-highlight-word l4r-selection-word-highlight";
      Object.assign(mark.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.right - rect.left}px`, height: `${rect.bottom - rect.top}px` }); this.marks.append(mark);
    }
  }
  translated(text: string, complete = false): void {
    if (this.disposed) return;
    this.translationCopy = text; if (this.diagnosticCopy) delete this.diagnosticCopy.translation;
    this.translation.setAttribute("aria-busy", String(!complete));
    // One translation can be published repeatedly as the glossary streams in.
    // Do not invalidate native text selection or measure its geometry again.
    if (this.translation.textContent === text) return;
    this.translation.textContent = text;
    // An in-memory hit can arrive before the secondary PDF pane's first
    // animation frame. Place it before exposing the completed translation.
    if (!this.card.dataset.placement) this.position();
    else this.schedulePlacement();
  }
  analyzed(result: SelectionAnalysis): void {
    if (this.disposed) return;
    if (this.diagnosticCopy) delete this.diagnosticCopy.analysis;
    this.source.hidden = true; this.analysis.replaceChildren(); this.analysis.setAttribute("aria-busy", "false");
    if (result.unavailable) {
      this.analysisCopy = result.unavailable;
      this.source.hidden = this.selection.kind === "word"; this.analysis.textContent = result.unavailable;
      this.analysis.classList.add("l4r-analysis-notice"); this.position(); return;
    }
    const describe = (blocks: AnalysisBlock[]): string => blocks.map(block => [
      [block.role, block.text, block.meaning, block.intent, block.relation].filter(Boolean).join(" · "), block.children ? describe(block.children) : ""
    ].filter(Boolean).join("\n")).join("\n");
    this.analysisCopy = describe(result.blocks);
    const doc = this.root.ownerDocument, list = html(doc, "div"); list.className = "l4r-analysis-blocks";
    const render = (parent: HTMLElement, blocks: AnalysisBlock[], colours?: Map<string, number>) => {
      for (const block of blocks) {
        if (!colours && block.isClause && block.children?.length) {
          const clause = html(doc, "span"); clause.className = "l4r-analysis-clause"; clause.title = [block.role, block.meaning].filter(Boolean).join("：");
          clause.setAttribute("role", "group"); clause.setAttribute("aria-label", clause.title);
          const label = html(doc, "span"); label.className = "l4r-analysis-clause-label"; label.textContent = clause.title;
          const contents = html(doc, "span"); contents.className = "l4r-analysis-blocks";
          clause.append(label, contents); render(contents, block.children); parent.append(clause); continue;
        }
        const item = html(doc, "span"); item.className = "l4r-analysis-block"; item.dataset.role = block.role;
        item.dataset.tone = colours ? colours.has(block.role) ? "paragraph" : "neutral" : Object.hasOwn(tones, block.role) ? tones[block.role] : "neutral";
        if (colours?.has(block.role)) item.style.setProperty("--l4r-role-hue", String(colours.get(block.role)));
        const field = (name: string, text: string) => { const node = html(doc, "span"); node.className = `l4r-analysis-${name}`; node.textContent = text; node.dir = "auto"; item.append(node); };
        if (colours) {
          field("text", block.text);
          const annotation = html(doc, "span"); annotation.className = "l4r-analysis-annotation"; annotation.dir = "auto";
          const prefix = html(doc, "strong"); prefix.className = "l4r-analysis-prefix"; prefix.textContent = block.role + (block.meaning ? "：" : "");
          annotation.append(prefix);
          if (block.meaning) { const meaning = html(doc, "span"); meaning.className = "l4r-analysis-meaning"; meaning.textContent = block.meaning; annotation.append(meaning); }
          item.append(annotation);
        } else {
          field("role", block.role === "标点" ? "\u00a0" : block.role); field("text", block.text);
          if (block.meaning) field("meaning", block.meaning);
        }
        // Older cached results can contain extra explanations. Keep those in a
        // tooltip rather than adding rows to the source/meaning alignment.
        if (block.intent || block.relation) item.title = [block.intent, block.relation].filter(Boolean).join(" · ");
        parent.append(item);
      }
    };
    let sentences = result.sentences;
    if (!sentences?.length) {
      const texts = [...new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(this.selection.text)].map(piece => piece.segment.trim()).filter(Boolean);
      try { sentences = groupAnalysisSentences(result.blocks, texts); }
      catch { sentences = [{ text: this.selection.text, blocks: result.blocks }]; }
    }
    if (this.selection.kind === "paragraph") {
      let paragraph = sentences.map(sentence => sentence.blocks.length === 1 && sentence.blocks[0].text === sentence.text ? sentence.blocks[0] : {
        text: sentence.text, role: [...new Set(sentence.blocks.map(block => block.role))].join(" / "),
        meaning: [...new Set(sentence.blocks.flatMap(block => [block.meaning, block.intent, block.relation]).filter(Boolean))].join("；")
      });
      if (result.skippedFragments && this.selection.fragments.length) {
        let index = 0;
        paragraph = this.selection.fragments.map(fragment => isComplete(fragment) ? paragraph[index++] : {
          text: normalizeSelectionText(fragment.sentence.text.slice(fragment.start, fragment.end)), role: "片段", meaning: ""
        }).filter((block): block is AnalysisBlock => !!block);
      }
      this.analysisCopy = paragraph.map(block => [block.text,
        block.role + "：" + [block.meaning, block.intent, block.relation].filter(Boolean).join("；"),
        block.children ? describe(block.children) : ""].filter(Boolean).join("\n")).join("\n");
      render(list, paragraph, paragraphColours(paragraph));
    } else render(list, result.blocks);
    this.analysis.append(list);
    if (result.skippedFragments) { const note = html(doc, "div"); note.className = "l4r-analysis-notice"; note.textContent = `已略过 ${result.skippedFragments} 处不完整句子；下方译文和发音仍包含完整选区。`; this.analysis.append(note); this.analysisCopy += "\n" + note.textContent; }
    this.position();
  }
  pronunciation(status: PronunciationStatus, message?: string): void {
    if (this.disposed || !this.speechButton || !this.speechStatus) return;
    this.speechButton.disabled = status === "loading";
    setButtonIcon(this.speechButton, status === "playing" ? "repeat" : "volume", status === "playing" ? "重播选区" : "朗读选区");
    this.speechButton.title = status === "playing" ? "重播选区" : "仅朗读选中的文本";
    const source = this.voiceSource;
    this.speechStatus.textContent = message || ({
      loading: source ? "准备" + source + "…" : "准备发音…",
      playing: source || "正在发音", ready: "", error: "发音暂不可用"
    })[status];
    this.speechStatus.dataset.status = status; this.schedulePlacement();
  }
  retrying(part: "translation" | "analysis"): void {
    if (this.disposed) return;
    this.retry.hidden = true;
    const target = part === "analysis" ? this.analysis : this.translation;
    target.textContent = part === "analysis" ? "重新解析中…" : "重新翻译中…";
    target.setAttribute("aria-busy", "true");
    if (part === "analysis") this.analysisCopy = "";
    else this.translationCopy = "";
    delete this.diagnosticCopy[part];
    this.position();
  }
  failed(part: "translation" | "analysis", message: string, responseExcerpt?: string): void {
    if (this.disposed) return;
    const target = part === "translation" ? this.translation : this.analysis;
    target.textContent = `${part === "translation" ? "翻译" : "解析"}暂不可用：${message}`;
    if (part === "analysis") this.analysisCopy = target.textContent;
    else this.translationCopy = target.textContent;
    (this.diagnosticCopy ||= {})[part] = responseExcerpt || "";
    if (responseExcerpt) {
      const doc = this.root.ownerDocument, details = html(doc, "details"), summary = html(doc, "summary"), response = html(doc, "pre");
      details.className = "l4r-selection-diagnostic"; summary.textContent = "查看模型返回"; response.textContent = responseExcerpt;
      details.append(summary, response); details.addEventListener("toggle", this.schedulePlacement); target.append(details);
    }
    target.setAttribute("aria-busy", "false"); this.retry.hidden = false; this.position();
  }
  readonly schedulePlacement = (): void => {
    if (!this.disposed && !this.frame) this.frame = this.selection.window.requestAnimationFrame(() => { this.frame = 0; this.position(); });
  };
  private observeGeometry(): void {
    let win: Window | null = this.selection.window;
    // The native color toolbar lives in the parent reader document. Its own
    // deferred placement and late menu changes must update our exclusion area.
    for (let depth = 0; win && depth < 8; depth++) {
      try {
        const doc = win.document, Observer = (win as any).MutationObserver;
        if (Observer && doc.body) {
          const observer = new Observer((records: MutationRecord[]) => {
            if (records.some(record => !this.root.contains(record.target))) { this.observeResizes(); this.schedulePlacement(); }
          });
          const options = { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden", "aria-hidden"] };
          observer.observe(doc.body, typeof Cu === "undefined" ? options : Cu.cloneInto(options, win));
          this.observers.push(observer);
        }
        const frame: Element | null = win.frameElement;
        win = frame?.ownerDocument.defaultView || null;
      } catch { break; }
    }
    const Observer = (this.selection.window as any).ResizeObserver;
    if (Observer) { this.resizeObserver = new Observer(this.schedulePlacement); this.observeResizes(); }
  }
  private observeResizes(): void {
    if (!this.resizeObserver || this.disposed) return;
    const targets = new Set<Element>([this.card]);
    const ancestors = (element: Element | null) => {
      for (let count = 0; element && count < 16; count++, element = element.parentElement) targets.add(element);
    };
    let win: Window | null = this.selection.window;
    for (let depth = 0; win && depth < 8; depth++) {
      try {
        for (const popup of win.document.querySelectorAll(".view-popup")) ancestors(popup);
        const frame: Element | null = win.frameElement;
        ancestors(frame); win = frame?.ownerDocument.defaultView || null;
      } catch { break; }
    }
    for (const old of this.resizeTargets) if (!targets.has(old)) this.resizeObserver.unobserve(old);
    for (const target of targets) if (!this.resizeTargets.has(target)) this.resizeObserver.observe(target);
    this.resizeTargets = targets;
  }
  private position(): void {
    if (this.disposed || this.card.isConnected === false) return;
    const win = this.selection.window, word = this.selection.kind === "word";
    const maxWidth = Math.max(1, Math.min(this.dictionary ? 488 : word ? 320 : 560, win.innerWidth - 24));
    const maxHeight = Math.max(1, Math.min(win.innerHeight - 24, win.innerHeight * .65, 640));
    this.card.style.maxWidth = `${maxWidth}px`; this.card.style.maxHeight = `${maxHeight}px`;
    let native: ScreenRect[] = [];
    try { native = this.obstacles(); } catch { /* A closing reader can lose its outer document. */ }
    const selected = this.selection.selectionRects || [this.selection.anchor];
    const viewport = { width: win.innerWidth, height: win.innerHeight };
    for (let pass = 0; pass < 3; pass++) {
      const box = this.card.getBoundingClientRect();
      const size = { width: box.width, height: box.height, minWidth: Math.min(box.width, this.dictionary ? 220 : word ? 72 : 160), minHeight: Math.min(box.height, this.dictionary ? 122 : word ? 36 : 64), preferAbove: !!this.dictionary };
      let placed = placeSelectionPopup(this.selection.anchor, size, viewport, [...native, ...selected]);
      // A long selection can fill the whole viewport. The native toolbar stays
      // a hard exclusion; covering earlier selected lines is a last resort.
      if (!placed.fits) placed = placeSelectionPopup(this.selection.anchor, size, viewport, native);
      if (!placed.fits) {
        this.card.style.visibility = "hidden"; this.card.dataset.placement = "blocked";
        break;
      }
      this.card.style.visibility = placed.fits ? "visible" : "hidden";
      this.card.dataset.placement = placed.fits ? "visible" : "blocked";
      this.card.style.maxWidth = `${Math.min(maxWidth, placed.maxWidth)}px`;
      this.card.style.maxHeight = `${Math.min(maxHeight, placed.maxHeight)}px`;
      this.card.style.left = `${placed.left}px`; this.card.style.top = `${placed.top}px`;
      const after = this.card.getBoundingClientRect();
      if (Math.abs(after.width - box.width) < 1 && Math.abs(after.height - box.height) < 1) break;
    }
  }
  dispose(): void {
    this.disposed = true; this.dictionary?.dispose();
    if (this.frame) this.selection.window.cancelAnimationFrame(this.frame);
    this.resizeObserver?.disconnect(); this.resizeTargets.clear(); for (const observer of this.observers) observer.disconnect(); this.root.remove();
  }
}
