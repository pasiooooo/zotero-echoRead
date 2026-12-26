// SPDX-License-Identifier: AGPL-3.0-only
import type { ScreenRect } from "./zotero-adapter";

export interface SelectionPopupSize { width: number; height: number; minWidth?: number; minHeight?: number; preferAbove?: boolean }
export interface SelectionPopupViewport { width: number; height: number }
export interface SelectionPopupPlacement { left: number; top: number; maxWidth: number; maxHeight: number; fits: boolean }
const MARGIN = 12, GAP = 10, EPSILON = .01;
const width = (rect: ScreenRect) => rect.right - rect.left;
const height = (rect: ScreenRect) => rect.bottom - rect.top;
const valid = (rect: ScreenRect) => [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite) && width(rect) > 0 && height(rect) > 0;
const contains = (outer: ScreenRect, inner: ScreenRect) => outer.left <= inner.left + EPSILON && outer.top <= inner.top + EPSILON
  && outer.right >= inner.right - EPSILON && outer.bottom >= inner.bottom - EPSILON;
const overlaps = (a: ScreenRect, b: ScreenRect) => a.left < b.right - EPSILON && a.right > b.left + EPSILON
  && a.top < b.bottom - EPSILON && a.bottom > b.top + EPSILON;
const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(value, maximum));

/** Find a readable empty rectangle; fits=false means the caller must not show a card there. */
export function placeSelectionPopup(anchor: ScreenRect, size: SelectionPopupSize, viewport: SelectionPopupViewport,
  obstacles: ScreenRect[] = []): SelectionPopupPlacement {
  const fallback = { left: Math.max(0, Math.min(MARGIN, Number.isFinite(viewport.width) ? viewport.width : 0)),
    top: Math.max(0, Math.min(MARGIN, Number.isFinite(viewport.height) ? viewport.height : 0)), maxWidth: 0, maxHeight: 0, fits: false };
  if (!valid(anchor) || ![size.width, size.height, viewport.width, viewport.height].every(value => Number.isFinite(value) && value > 0)) return fallback;
  const bounds: ScreenRect = { left: MARGIN, top: MARGIN, right: viewport.width - MARGIN, bottom: viewport.height - MARGIN };
  const minimumWidth = Math.min(size.width, size.minWidth ?? 160), minimumHeight = Math.min(size.height, size.minHeight ?? 72);
  if (!valid(bounds) || minimumWidth <= 0 || minimumHeight <= 0 || !Number.isFinite(minimumWidth + minimumHeight)
    || width(bounds) + EPSILON < minimumWidth || height(bounds) + EPSILON < minimumHeight) return fallback;
  const blocked = [anchor, ...obstacles].filter(valid).map(rect => ({
    left: Math.max(bounds.left, rect.left - GAP), top: Math.max(bounds.top, rect.top - GAP),
    right: Math.min(bounds.right, rect.right + GAP), bottom: Math.min(bounds.bottom, rect.bottom + GAP)
  })).filter(valid);
  let regions: ScreenRect[] = [bounds];
  for (const obstacle of blocked) {
    const next: ScreenRect[] = [];
    for (const region of regions) {
      if (!overlaps(region, obstacle)) { next.push(region); continue; }
      next.push(
        { ...region, bottom: Math.min(region.bottom, obstacle.top) },
        { ...region, top: Math.max(region.top, obstacle.bottom) },
        { ...region, right: Math.min(region.right, obstacle.left) },
        { ...region, left: Math.max(region.left, obstacle.right) }
      );
    }
    const usable = next.filter(rect => width(rect) + EPSILON >= minimumWidth && height(rect) + EPSILON >= minimumHeight);
    regions = usable.filter((rect, index) => !usable.some((other, otherIndex) => otherIndex !== index && contains(other, rect)
      && (!contains(rect, other) || otherIndex < index)));
    if (!regions.length) return fallback;
  }
  const complete = regions.filter(rect => width(rect) + EPSILON >= size.width && height(rect) + EPSILON >= size.height);
  const candidates = complete.length ? complete : regions;
  let best: SelectionPopupPlacement | undefined, bestScore = Infinity;
  for (const region of candidates) {
    const cardWidth = Math.min(size.width, width(region)), cardHeight = Math.min(size.height, height(region));
    const left = clamp(anchor.left, region.left, region.right - cardWidth);
    for (const preferredTop of [anchor.bottom + GAP, anchor.top - GAP - cardHeight, anchor.top]) {
      const top = clamp(preferredTop, region.top, region.bottom - cardHeight);
      const rect = { left, top, right: left + cardWidth, bottom: top + cardHeight };
      const dx = Math.max(anchor.left - rect.right, rect.left - anchor.right, 0);
      const dy = Math.max(anchor.top - rect.bottom, rect.top - anchor.bottom, 0);
      const direction = rect.top >= anchor.bottom ? (size.preferAbove ? 2 : 0)
        : rect.bottom <= anchor.top ? (size.preferAbove ? 0 : 2) : 4;
      const loss = (1 - cardWidth / size.width) * 4000 + (1 - cardHeight / size.height) * 1000;
      const score = loss + Math.hypot(dx, dy) + direction + Math.abs(left - anchor.left) * .01;
      if (score < bestScore) { bestScore = score; best = { left, top, maxWidth: cardWidth, maxHeight: cardHeight, fits: true }; }
    }
  }
  return best || fallback;
}
