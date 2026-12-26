// SPDX-License-Identifier: AGPL-3.0-only
import type { PlaybackState } from "./engine";
import type { ScreenRect, ZoteroAdapter } from "./zotero-adapter";

const darkPalette = "--l4r-ink:#f1f2f4;--l4r-muted:#b2b7c0;--l4r-button:#34363b;--l4r-field:#282a2e;--l4r-border:#62666f;--l4r-rule:#45484f;--l4r-paper:rgba(34,36,40,.96);--l4r-glass:rgba(34,36,40,.91);--l4r-accent:#93c4ff;--l4r-selected:#34475d;--l4r-warning-ink:#efc27d;color-scheme:dark";
export const CSS = `
.l4r-controls,.l4r-settings,.l4r-layer{--l4r-ink:#24262b;--l4r-muted:#626770;--l4r-button:#f0f1f3;--l4r-field:#fff;--l4r-border:#c6c9d0;--l4r-rule:#e1e3e7;--l4r-paper:rgba(255,255,255,.96);--l4r-glass:rgba(255,255,255,.88);--l4r-accent:#1767ba;--l4r-selected:#e6effa;--l4r-warning-ink:#936016;color:var(--l4r-ink);color-scheme:light}
.l4r-controls{display:inline-flex;align-items:center;gap:2px;margin-inline:5px;font:inherit;min-width:0;max-width:min(470px,calc(100vw - 160px));overflow-x:auto;scrollbar-width:thin}
.l4r-controls button,.l4r-controls select,.l4r-settings button,.l4r-settings input,.l4r-settings select{box-sizing:border-box;background:var(--l4r-button);color:var(--l4r-ink);border:1px solid var(--l4r-border);border-radius:5px;font:inherit}
.l4r-controls button,.l4r-controls select{flex:0 0 auto;font-size:12px;height:28px;min-width:28px;padding:3px 5px;cursor:pointer;white-space:nowrap}
.l4r-controls button{border-color:transparent;display:inline-flex;align-items:center;justify-content:center}
.l4r-controls button[aria-pressed=true]{background:var(--l4r-selected);color:var(--l4r-accent)}
.l4r-controls button[data-action=toggle]{color:var(--l4r-accent)}
.l4r-controls select{border-color:transparent;max-width:94px}
.l4r-icon-select{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:28px;height:28px;border-radius:5px;color:var(--l4r-ink);background:var(--l4r-button)}
.l4r-icon-select>select{position:absolute!important;inset:0;display:block!important;margin:0!important;padding:0!important;width:100%!important;height:100%!important;min-width:0!important;max-width:none!important;opacity:0;cursor:pointer}
.l4r-icon-select:hover{background:var(--l4r-selected)}.l4r-icon-select:has(select:focus-visible){outline:2px solid var(--l4r-accent);outline-offset:-2px}
.l4r-icon-select:has(select:disabled){opacity:.45;cursor:default}
.l4r-icon{width:16px;height:16px;flex:none;display:block;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.l4r-controls button:hover,.l4r-settings button:hover{background:var(--l4r-selected)}
.l4r-controls,.l4r-controls *{-moz-window-dragging:no-drag}
.l4r-controls :focus-visible{outline:2px solid var(--l4r-accent);outline-offset:-2px}
.l4r-settings :focus-visible{outline:2px solid var(--l4r-accent);outline-offset:2px}
.l4r-controls :disabled,.l4r-settings :disabled{opacity:.5;cursor:default}
.l4r-status:not(:empty){min-width:60px}
.l4r-status{flex:0 0 auto;max-width:96px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:11px;color:var(--l4r-muted);font-variant-numeric:tabular-nums}
.l4r-controls.l4r-controls-stacked{position:absolute;top:100%;inset-inline-end:calc(var(--toolbar-placeholder-width,0px) + 4px);z-index:1;box-sizing:border-box;width:max-content;max-width:calc(100% - 16px);height:36px;margin:0;padding:0 4px;justify-content:flex-end;background:var(--material-toolbar,var(--l4r-paper));border:var(--material-panedivider,1px solid var(--l4r-rule));border-top:0;border-radius:0 0 8px 8px;box-shadow:0 4px 10px #0000001f}
.l4r-layer{position:fixed;inset:0;z-index:10000;pointer-events:none;font:inherit}
.l4r-highlight{position:fixed;background:rgba(29,117,181,.10);border-radius:2px;pointer-events:none}
.l4r-highlight-word{background:rgba(29,117,181,.24);border-bottom:2px solid var(--l4r-accent);box-sizing:border-box}
.l4r-card{position:fixed;box-sizing:border-box;width:min(440px,calc(100vw - 24px));padding:10px 14px;background:var(--l4r-paper);color:var(--l4r-ink);border:1px solid var(--l4r-border);border-radius:9px;box-shadow:0 5px 20px #0002;pointer-events:auto;font-size:14px;line-height:1.65;max-height:45vh;overflow:auto;scrollbar-width:thin}
.l4r-layer[hidden],.l4r-card[hidden],.l4r-word-gloss[hidden],.l4r-settings [hidden]{display:none!important}
.l4r-translation{white-space:pre-wrap;overflow-wrap:anywhere}
.l4r-word-gloss{position:fixed;box-sizing:border-box;max-width:min(260px,calc(100vw - 16px));max-height:25vh;overflow:hidden;margin:0;padding:4px 8px;border:1px solid var(--l4r-border);border-radius:6px;background:var(--l4r-paper);color:var(--l4r-ink);box-shadow:0 3px 12px #0002;pointer-events:none;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
@supports(backdrop-filter:blur(12px)){.l4r-card,.l4r-word-gloss{background:var(--l4r-glass);backdrop-filter:blur(12px)}}
.l4r-settings{font:inherit;font-size:13px;box-sizing:border-box;width:100%;max-width:680px;padding:4px 2px 0}
.l4r-settings h2{font-size:18px;font-weight:600;margin:0 0 16px;line-height:1.4}
.l4r-settings h3{font-size:13px;font-weight:600;margin:0 0 10px}
.l4r-settings p{font-size:12px;line-height:1.6;margin:8px 0;color:var(--l4r-muted)}
.l4r-settings .l4r-tabs{display:flex;gap:22px;border-bottom:1px solid var(--l4r-rule);margin-bottom:18px}
.l4r-settings .l4r-tabs button{border:0;border-radius:0;background:transparent;padding:0 2px 10px;position:relative;color:var(--l4r-muted)}
.l4r-settings .l4r-tabs button[aria-selected=true]{color:var(--l4r-accent);font-weight:600;box-shadow:inset 0 -2px var(--l4r-accent)}
.l4r-settings label{display:block;font-size:12px;min-width:0}
.l4r-settings .l4r-fields{display:grid;gap:12px;margin-top:16px}
.l4r-settings input:not([type=checkbox]),.l4r-settings select{display:block;width:100%;height:32px;margin-top:5px;padding:5px 8px;background:var(--l4r-field);font-size:12px;min-width:0}
.l4r-settings input::placeholder{color:var(--l4r-muted);opacity:1}
.l4r-settings .l4r-profile-row{display:flex;align-items:flex-end;gap:5px}
.l4r-profile-row>label{flex:1}.l4r-profile-row>div{display:flex;gap:3px;padding-bottom:1px}
.l4r-settings button{font:inherit;font-size:12px;padding:6px 11px;cursor:pointer;white-space:nowrap}
.l4r-settings .l4r-icon-button{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:5px;background:transparent;border-color:transparent}
.l4r-settings .l4r-subheading{display:flex;align-items:center;justify-content:space-between;margin:20px 0 8px;border-top:1px solid var(--l4r-rule);padding-top:16px}
.l4r-settings .l4r-fields>.l4r-subheading{margin:4px 0 0;padding-top:13px}
.l4r-subheading h3{margin:0}.l4r-settings .l4r-voice-row{display:flex;align-items:flex-end;gap:4px;margin:9px 0}
.l4r-voice-row>label{flex:1;display:flex;align-items:center;gap:14px}.l4r-voice-row select{flex:1;margin:0;width:0}.l4r-language-name{width:74px;flex:none;color:var(--l4r-muted)}
.l4r-settings .l4r-check{display:flex;gap:8px;align-items:flex-start;line-height:1.6;margin:12px 0;cursor:pointer}
.l4r-check input{flex:none;margin:3px 0 0;accent-color:var(--l4r-accent)}
.l4r-settings .l4r-fields>.l4r-check{margin:0}
.l4r-settings .l4r-voice-row:first-child{margin-top:0}.l4r-settings .l4r-voice-row:last-child{margin-bottom:0}
.l4r-settings details{border-top:1px solid var(--l4r-rule);margin-top:18px;padding-top:13px}
.l4r-settings .l4r-fields>details{margin-top:2px}
.l4r-settings details:not([open])>.l4r-details-body{display:none}
.l4r-settings summary{font-size:12px;color:var(--l4r-muted);cursor:pointer;line-height:1.8;list-style-position:inside}
.l4r-settings .l4r-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.l4r-settings .l4r-model-row{display:flex;align-items:flex-end;gap:5px}.l4r-model-row>.l4r-model-field{flex:1;min-width:0}
.l4r-model-input{position:relative;display:flex;align-items:center;gap:0;min-width:0;margin-top:5px;border:1px solid var(--l4r-border);border-radius:5px;background:var(--l4r-field)}
.l4r-settings .l4r-model-input>input{margin:0;border:0;background:transparent;flex:1;width:0;cursor:text}.l4r-settings .l4r-model-input>input[readonly]{cursor:pointer}
.l4r-settings .l4r-model-input>input:focus-visible{outline-offset:0}
.l4r-model-input:focus-within{border-color:var(--l4r-accent)}
.l4r-model-list{position:absolute;z-index:100;top:calc(100% + 4px);left:0;right:0;max-height:240px;overflow:auto;box-sizing:border-box;padding:4px;border:1px solid var(--l4r-border);border-radius:6px;background:var(--l4r-field);box-shadow:0 5px 16px #0002;scrollbar-width:thin}
.l4r-model-list[data-side=above]{top:auto;bottom:calc(100% + 4px)}
.l4r-settings .l4r-model-list>.l4r-model-option{display:block;width:100%;padding:6px 8px;border:0;border-radius:3px;background:transparent;text-align:start;white-space:normal;overflow-wrap:anywhere;font-size:12px;line-height:1.5}
.l4r-settings .l4r-model-list>.l4r-model-option[data-active=true]{background:var(--l4r-selected)}
.l4r-settings .l4r-model-list>.l4r-model-option[aria-selected=true]{color:var(--l4r-accent);font-weight:600}
.l4r-model-list-note{padding:7px 8px;color:var(--l4r-muted);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.l4r-settings .l4r-profile-name{margin-bottom:12px}.l4r-settings .l4r-heading{display:flex;align-items:center;gap:9px;margin-bottom:16px}.l4r-heading img{width:28px;height:28px}.l4r-settings .l4r-heading h2{margin:0}
.l4r-settings .l4r-shortcuts{display:grid;grid-template-columns:minmax(150px,1fr) 120px;gap:10px 16px;align-items:center;margin:14px 0}
.l4r-shortcuts input{margin:0!important;text-align:center;font-variant-numeric:tabular-nums;cursor:pointer}
.l4r-settings .l4r-maintenance{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.l4r-settings .l4r-notice{font-size:11px;line-height:1.6;color:var(--l4r-muted)}
.l4r-settings footer{display:flex;align-items:center;gap:12px;border-top:1px solid var(--l4r-rule);margin-top:20px;padding:12px 0 0;background:transparent}
.l4r-settings footer p{flex:1;margin:0}.l4r-settings .l4r-primary{background:#1767ba;border-color:#1767ba;color:#fff;min-width:70px}
.l4r-settings .l4r-primary:hover{filter:brightness(1.08);background:#1767ba}
.l4r-settings .l4r-primary:disabled{background:var(--l4r-button);border-color:var(--l4r-border);color:var(--l4r-muted);opacity:1;filter:none}
.l4r-settings footer{justify-content:flex-end}
.l4r-settings .l4r-settings-message{white-space:pre-wrap;color:var(--l4r-ink)}.l4r-settings-message:empty{display:none}
@media(max-width:420px){.l4r-settings .l4r-grid{grid-template-columns:1fr}.l4r-settings .l4r-tabs{gap:18px}.l4r-settings .l4r-shortcuts{grid-template-columns:1fr 100px}}
@media(prefers-reduced-transparency:reduce){.l4r-card,.l4r-word-gloss{background:var(--l4r-field);backdrop-filter:none}}
@media(prefers-color-scheme:dark){:where(:root:not([data-color-scheme=light])) :is(.l4r-controls,.l4r-settings,.l4r-layer){${darkPalette}}}
[data-color-scheme=dark] :is(.l4r-controls,.l4r-settings,.l4r-layer){${darkPalette}}
[data-color-scheme=light] :is(.l4r-controls,.l4r-settings,.l4r-layer){color-scheme:light}
`;

export function html<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K): HTMLElementTagNameMap[K] {
  return doc.createElementNS("http://www.w3.org/1999/xhtml", tag) as HTMLElementTagNameMap[K];
}

export function installStyle(doc: Document): void {
  const existing = doc.getElementById("l4r-style");
  if (existing) { if (existing.textContent !== CSS) existing.textContent = CSS; return; }
  const style = html(doc, "style"); style.id = "l4r-style"; style.textContent = CSS;
  (doc.head || doc.documentElement).append(style);
}
export function button(doc: Document, label: string, title: string, action: () => void): HTMLButtonElement {
  const element = html(doc, "button"); element.type = "button"; element.textContent = label;
  element.title = title; element.setAttribute("aria-label", title);
  element.addEventListener("click", action); return element;
}

const icons = {
  close: ["M6 6l12 12M18 6 6 18"], volume: ["M4 9h4l5-4v14l-5-4H4Z", "M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"],
  play: ["m9 5 10 7-10 7Z"], pause: ["M8 5v14M16 5v14"],
  previous: ["M5 5v14m14-14L9 12l10 7Z"], next: ["M19 5v14M5 5l10 7-10 7Z"],
  repeat: ["m16 2 4 4-4 4M20 6H9a6 6 0 0 0-6 6m5 10-4-4 4-4M4 18h11a6 6 0 0 0 6-6"],
  stop: ["M6 6h12v12H6Z"], follow: ["M12 2v4m0 12v4M2 12h4m12 0h4", "M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z", "M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"],
  translate: ["M3 5h11M8 3v2m-3 4c1 4 4 6 8 8M12 5c-1 5-4 9-9 12m10 4 4-11 4 11m-6.5-4h5"],
  selectionTranslate: ["M7 3H3v4m14-4h4v4M3 17v4h4m14-4v4h-4", "m7 16 5-9 5 9m-8-3h6"],
  language: ["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z", "M3 12h18M12 3c4 4 4 14 0 18-4-4-4-14 0-18Z"],
  chevronDown: ["m6 9 6 6 6-6"],
  settings: ["M4 7h16M4 17h16M8 4v6m8 4v6"], plus: ["M12 5v14M5 12h14"],
  copy: ["M8 8h12v12H8ZM16 4H4v12"], trash: ["M3 6h18M9 6V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7"],
  refresh: ["M20 4v6h-6m-10 10v-6h6M5.5 8a7 7 0 0 1 11.7-3L20 8M4 16l2.8 3A7 7 0 0 0 18.5 16"]
} as const;
export type IconName = keyof typeof icons;
export function setButtonIcon(element: HTMLButtonElement, name: IconName, label?: string): void {
  if (label) element.setAttribute("aria-label", label);
  if (element.dataset.icon === name && element.firstElementChild?.namespaceURI === "http://www.w3.org/2000/svg") return;
  const doc = element.ownerDocument, svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("class", "l4r-icon"); svg.setAttribute("aria-hidden", "true");
  for (const data of icons[name]) { const path = doc.createElementNS(svg.namespaceURI, "path"); path.setAttribute("d", data); svg.append(path); }
  element.replaceChildren(svg); element.dataset.icon = name;
}
export function iconButton(doc: Document, name: IconName, label: string, title: string, action: () => void): HTMLButtonElement {
  const element = button(doc, label, title, action); element.className = "l4r-icon-button";
  setButtonIcon(element, name, label); return element;
}
export function iconSelect(doc: Document, name: IconName, select: HTMLSelectElement): HTMLSpanElement {
  const wrapper = html(doc, "span"); wrapper.className = "l4r-icon-select";
  const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24"); icon.setAttribute("class", "l4r-icon"); icon.setAttribute("aria-hidden", "true");
  for (const data of icons[name]) { const path = doc.createElementNS(icon.namespaceURI, "path"); path.setAttribute("d", data); icon.append(path); }
  wrapper.append(icon, select); return wrapper;
}

export function placeGloss(word: ScreenRect, width: number, height: number, viewportWidth: number, viewportHeight: number): { left: number; top: number } | undefined {
  if (![word.left, word.right, word.top, word.bottom, width, height].every(Number.isFinite)
    || word.bottom <= 0 || word.top >= viewportHeight || word.right <= 0 || word.left >= viewportWidth) return;
  const left = Math.max(8, Math.min((word.left + word.right - width) / 2, viewportWidth - width - 8));
  if (word.top - height - 6 >= 8) return { left, top: word.top - height - 6 };
  if (word.bottom + height + 6 <= viewportHeight - 8) return { left, top: word.bottom + 6 };
}

export class Overlay {
  private root: HTMLDivElement;
  private marks: HTMLDivElement;
  private card: HTMLElement;
  private translation: HTMLElement;
  private gloss: HTMLElement;
  private disposed = false;
  private state?: PlaybackState;
  private renderFrame = 0;
  private onScroll = () => this.schedule();
  private onUnload = () => this.dispose();
  private mutation: MutationObserver;
  private readonly viewWindow: Window;
  constructor(private adapter: ZoteroAdapter) {
    this.viewWindow = adapter.window;
    const doc = this.viewWindow.document;
    installStyle(doc);
    this.root = doc.createElement("div"); this.root.className = "l4r-layer";
    this.root.setAttribute("aria-label", "听读译文与语境词义");
    this.marks = doc.createElement("div"); this.root.append(this.marks);
    this.card = doc.createElement("section"); this.card.className = "l4r-card"; this.card.hidden = true;
    const child = (className: string) => { const el = doc.createElement("div"); el.className = className; this.card.append(el); return el; };
    this.card.setAttribute("aria-label", "当前句译文");
    this.translation = child("l4r-translation"); this.translation.setAttribute("aria-live", "polite");
    this.gloss = doc.createElement("div"); this.gloss.className = "l4r-gloss l4r-word-gloss"; this.gloss.hidden = true; this.gloss.dataset.current = "true";
    this.root.append(this.card, this.gloss); doc.body.append(this.root);
    this.viewWindow.addEventListener("scroll", this.onScroll, true);
    this.viewWindow.addEventListener("resize", this.onScroll);
    this.viewWindow.addEventListener("unload", this.onUnload, { once: true });
    const Observer = (adapter.window as any).MutationObserver;
    this.mutation = new Observer((records: MutationRecord[]) => {
      if (records.some(r => !this.root.contains(r.target))) this.schedule();
    });
    const viewer = doc.getElementById("viewer");
    if (viewer) this.mutation.observe(viewer, Cu.cloneInto({ childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] }, adapter.window));
  }
  update(state: PlaybackState): void {
    if (this.disposed) return;
    const previous = this.state; this.state = state;
    if (!state.sentence || ["idle", "complete"].includes(state.status)) {
      if (this.renderFrame) this.viewWindow.cancelAnimationFrame(this.renderFrame);
      this.renderFrame = 0; this.marks.replaceChildren(); this.clearGloss();
      this.card.hidden = true; this.root.hidden = true; return;
    }
    // Clear obsolete content immediately; layout and new content are drawn once per frame.
    if (previous?.sentence !== state.sentence || previous?.tokenIds.join("\0") !== state.tokenIds.join("\0")) {
      this.marks.replaceChildren(); this.clearGloss();
    }
    if (state.translationEnabled === false || state.insightError || !["playing", "paused"].includes(state.status)) this.clearGloss();
    if (previous?.sentence !== state.sentence || state.translationEnabled === false || !state.insight?.translation) this.card.hidden = true;
    this.schedule();
  }
  private schedule() {
    if (this.disposed) return;
    if (!this.renderFrame) this.renderFrame = this.viewWindow.requestAnimationFrame(() => { this.renderFrame = 0; this.render(); });
  }
  private render() {
    if (this.disposed) return;
    const state = this.state;
    this.marks.replaceChildren();
    const activeSentence = state?.sentence && state.status !== "idle" && state.status !== "complete";
    if (!activeSentence || !state?.sentence) {
      this.card.hidden = true;
      this.clearGloss(); this.root.hidden = true; return;
    }
    this.root.hidden = false;
    this.card.hidden = state.translationEnabled === false || !state.insight?.translation;
    const sentenceRects = this.adapter.screenRects(this.adapter.positions(state.sentence));
    const tokenRects = state.tokenIds.length ? this.adapter.screenRects(this.adapter.positions(state.sentence, state.tokenIds)) : [];
    const draw = (rects: ScreenRect[], word = false) => {
      for (const r of rects) {
        if (r.bottom < 0 || r.top > this.viewWindow.innerHeight) continue;
        const div = this.root.ownerDocument.createElement("div"); div.className = "l4r-highlight" + (word ? " l4r-highlight-word" : "");
        Object.assign(div.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
        this.marks.append(div);
      }
    };
    draw(sentenceRects); draw(tokenRects, true);
    const translated = state.insight?.translation || "";
    if (this.translation.textContent !== translated) this.translation.textContent = translated;
    if (!this.card.hidden) this.positionCard(sentenceRects);
    this.renderGloss(state, tokenRects);
  }
  private renderGloss(state: PlaybackState, rects: ScreenRect[]) {
    const phraseMode = state.glossMode === "phrase", tokens = state.sentence?.tokens || [];
    const indices = new Map(tokens.map((token, index) => [token.id, index]));
    const contiguous = (ids: string[]) => ids.length > 0 && ids.every((id, index) => indices.has(id)
      && (index === 0 || indices.get(id)! === indices.get(ids[index - 1])! + 1));
    const hasTiming = state.wordTimestamps || state.granularity === "word" || state.granularity === "phrase";
    const entry = hasTiming && state.translationEnabled !== false && !state.insightError
      && ["playing", "paused"].includes(state.status) && contiguous(state.tokenIds) && (phraseMode || state.tokenIds.length === 1)
      ? state.insight?.glosses.find(gloss => contiguous(gloss.tokenIds)
        && (phraseMode ? gloss.tokenIds.length === 1 || gloss.tokenIds.length < tokens.length : gloss.tokenIds.length === 1)
        && state.tokenIds.every(id => gloss.tokenIds.includes(id)))
      : undefined;
    const meaning = entry?.meaning.trim();
    if (!entry || !meaning) { this.clearGloss(); return; }
    this.gloss.textContent = meaning; this.gloss.hidden = true;
    const { innerWidth: width, innerHeight: height } = this.viewWindow;
    const anchors = entry.tokenIds.length > 1 ? this.adapter.screenRects(this.adapter.positions(state.sentence!, entry.tokenIds)) : rects;
    const word = anchors.find(rect => rect.bottom > 0 && rect.top < height && rect.right > 0 && rect.left < width);
    if (!word) return;
    this.gloss.hidden = false;
    const box = this.gloss.getBoundingClientRect();
    const blocked = [...anchors, ...rects, ...(!this.card.hidden ? [this.card.getBoundingClientRect()] : [])];
    const position = this.placeWordGloss(word, box.width, box.height, blocked);
    if (!position) { this.gloss.hidden = true; return; }
    this.gloss.style.left = `${position.left}px`; this.gloss.style.top = `${position.top}px`;
  }
  private placeWordGloss(word: ScreenRect, width: number, height: number, blocked: ScreenRect[]) {
    const preferred = placeGloss(word, width, height, this.viewWindow.innerWidth, this.viewWindow.innerHeight);
    if (!preferred) return;
    for (const top of [preferred.top, word.bottom + 6, word.top - height - 6]) {
      if (top < 8 || top + height > this.viewWindow.innerHeight - 8) continue;
      const box = { left: preferred.left, right: preferred.left + width, top, bottom: top + height };
      if (!blocked.some(other => box.left < other.right + 3 && box.right > other.left - 3 && box.top < other.bottom + 3 && box.bottom > other.top - 3)) return { left: preferred.left, top };
    }
  }
  private clearGloss() {
    this.gloss.hidden = true; this.gloss.textContent = "";
  }
  private positionCard(rects: ScreenRect[]) {
    const { innerWidth: width, innerHeight: height } = this.viewWindow;
    const visible = rects.filter(r => r.bottom > 0 && r.top < height);
    this.card.style.maxHeight = "45vh";
    const cardWidth = this.card.getBoundingClientRect().width;
    const left = Math.max(12, Math.min((visible[0]?.left ?? 12), width - cardWidth - 12));
    this.card.style.left = `${left}px`;
    const overlapping = visible.filter(r => r.right > left && r.left < left + cardWidth);
    const top = overlapping.length ? Math.min(...overlapping.map(r => r.top)) : 0;
    const bottom = overlapping.length ? Math.max(...overlapping.map(r => r.bottom)) : 0;
    const below = height - bottom - 20;
    const above = top - 20;
    const needed = this.card.getBoundingClientRect().height;
    if (!overlapping.length) this.card.style.top = `${Math.max(12, height - needed - 12)}px`;
    else if (below >= Math.min(needed, 90) || below >= above) {
      this.card.style.maxHeight = `${Math.max(0, below)}px`;
      this.card.style.top = `${bottom + 8}px`;
    } else {
      this.card.style.maxHeight = `${Math.max(0, above)}px`;
      this.card.style.top = `${Math.max(12, top - Math.min(needed, above) - 8)}px`;
    }
    // For a sentence taller than the viewport, don't cover the original text.
    if (overlapping.length && Math.max(above, below) < 42) {
      this.card.hidden = true;
    }
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.clearGloss();
    if (this.renderFrame) this.viewWindow.cancelAnimationFrame(this.renderFrame);
    this.viewWindow.removeEventListener("scroll", this.onScroll, true);
    this.viewWindow.removeEventListener("resize", this.onScroll);
    this.viewWindow.removeEventListener("unload", this.onUnload);
    this.mutation.disconnect(); this.root.ownerDocument.getElementById("l4r-style")?.remove(); this.root.remove();
  }
}
