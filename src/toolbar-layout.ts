// SPDX-License-Identifier: AGPL-3.0-only

export const STACKED_CONTROLS_CLASS = "l4r-controls-stacked";
const GROUP_GAP = 16;
const HYSTERESIS = 12;
const MAX_INLINE_WIDTH = 470;
const INLINE_MARGINS = 10;

/** Decides whether the plugin group must leave the native reader toolbar row. */
export function needsSecondRow(available: number, nativeWidth: number, controlsWidth: number, stacked: boolean): boolean {
  // Hidden reader tabs report zero geometry; keep their last known layout.
  if (!(available > 0) || !(controlsWidth > 0)) return stacked;
  return nativeWidth + controlsWidth + GROUP_GAP > available - (stacked ? HYSTERESIS : 0);
}

const px = (value: string) => Number.parseFloat(value) || 0;

/** Mounts controls in an already rendered reader, in the same slot Zotero gives plugins: before its own trailing buttons. */
export function mountToolbarControls(doc: Document, controls: HTMLElement): boolean {
  const sections = doc.querySelector(".toolbar .custom-sections");
  if (sections) {
    const section = doc.createElement("div"); section.className = "section";
    section.append(controls); sections.append(section); return true;
  }
  const end = doc.querySelector(".toolbar .end");
  if (end) { end.prepend(controls); return true; }
  const toolbar = doc.querySelector(".toolbar");
  toolbar?.append(controls);
  return !!toolbar;
}

/** Detaches controls and the section wrapper Zotero or the mount above created for them. */
export function unmountToolbarControls(controls: HTMLElement): void {
  const section = controls.parentElement?.classList?.contains("section") ? controls.parentElement : undefined;
  controls.remove();
  if (section && !section.childElementCount) section.remove();
}

export class ToolbarLayout {
  private toolbar?: Element;
  private observer?: ResizeObserver;
  private frame = 0;
  private disposed = false;
  private isStacked = false;

  constructor(private readonly controls: HTMLElement) {}

  schedule = (): void => {
    const win = this.controls.ownerDocument.defaultView;
    if (this.disposed || this.frame || !win) return;
    this.frame = win.requestAnimationFrame(() => { this.frame = 0; this.update(); });
  };

  get stacked(): boolean { return this.isStacked; }

  update(): void {
    if (this.disposed) return;
    const doc = this.controls.ownerDocument, win = doc.defaultView;
    const toolbar = this.controls.closest(".toolbar");
    if (toolbar !== this.toolbar) this.observe(toolbar);
    if (!toolbar || !win) { this.apply(false); return; }
    const toolbarStyle = win.getComputedStyle(toolbar);
    const available = toolbar.clientWidth - px(toolbarStyle.paddingLeft) - px(toolbarStyle.paddingRight);
    let occupied = 0;
    for (const child of toolbar.children) {
      if (win.getComputedStyle(child).position !== "absolute") occupied += child.getBoundingClientRect().width;
    }
    const stacked = this.stacked, controlsStyle = win.getComputedStyle(this.controls);
    const inlineWidth = stacked ? 0 : this.controls.getBoundingClientRect().width + px(controlsStyle.marginLeft) + px(controlsStyle.marginRight);
    const items = [...this.controls.children];
    // Reserve the status label's maximum width so changing progress text cannot make the row jump.
    const width = (item: Element) => item.classList.contains("l4r-status")
      ? Math.max(item.getBoundingClientRect().width, px(win.getComputedStyle(item).maxWidth))
      : item.getBoundingClientRect().width;
    const content = items.reduce((sum, item) => sum + width(item), 0)
      + Math.max(0, items.length - 1) * px(controlsStyle.columnGap);
    this.apply(needsSecondRow(available, occupied - inlineWidth, Math.min(content, MAX_INLINE_WIDTH) + INLINE_MARGINS, stacked));
  }

  dispose(): void {
    this.disposed = true;
    if (this.frame) this.controls.ownerDocument.defaultView?.cancelAnimationFrame(this.frame);
    this.frame = 0; this.observer?.disconnect(); this.observer = undefined; this.toolbar = undefined;
    this.apply(false);
  }

  private observe(toolbar: Element | null): void {
    this.observer?.disconnect(); this.observer = undefined; this.toolbar = toolbar || undefined;
    const Observer = (this.controls.ownerDocument.defaultView as any)?.ResizeObserver;
    if (!toolbar || !Observer) return;
    this.observer = new Observer(this.schedule) as ResizeObserver;
    for (const target of [toolbar, ...toolbar.children, ...this.controls.children]) this.observer.observe(target);
  }

  private apply(stacked: boolean): void {
    if (!stacked && !this.isStacked) return;
    this.isStacked = stacked;
    this.controls.classList.toggle(STACKED_CONTROLS_CLASS, stacked);
  }
}
