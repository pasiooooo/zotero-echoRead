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

/** A fixed edge and the space available for content growing away from it.
 * Translation, analysis, voice status and dictionary data can all arrive in
 * different frames. None of them should decide which side of the text to use. */
export interface SelectionSpace extends SelectionPopupPlacement {
  above: boolean;
  anchor: ScreenRect;
}

function sameSelectionLine(a: ScreenRect, b: ScreenRect): boolean {
  return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= Math.min(height(a), height(b)) * .5;
}

export function canKeepSelectionSpace(space: SelectionSpace, anchor: ScreenRect, viewport: SelectionPopupViewport,
  obstacles: ScreenRect[]): boolean {
  if (!space.fits || !valid(anchor) || !sameSelectionLine(space.anchor, anchor)) return false;
  // Zotero can reveal or hide a row of controls without moving the PDF.
  // An unchanged reserved rectangle is still safe in the resized viewport.
  if (space.left + space.maxWidth > viewport.width - MARGIN + EPSILON ||
    space.top + space.maxHeight > viewport.height - MARGIN + EPSILON) return false;
  // Character ink boxes and the PDF's token boxes differ by a few pixels.
  // Keep the original line as the reference so rounding cannot accumulate.
  const area = { left: space.left - 2, top: space.top - 2,
    right: space.left + space.maxWidth + 2, bottom: space.top + space.maxHeight + 2 };
  return ![anchor, ...obstacles].some(rect => valid(rect) && overlaps(area, rect));
}

export function selectionSpace(anchor: ScreenRect, selected: ScreenRect[], native: ScreenRect[],
  viewport: SelectionPopupViewport, size: SelectionPopupSize, preferredHeight = size.height): SelectionSpace {
  const bounds = { left: MARGIN, top: MARGIN, right: viewport.width - MARGIN, bottom: viewport.height - MARGIN };
  const lines = [anchor, ...selected].filter(valid);
  const controls = native.filter(r => valid(r) && overlaps(bounds, r));
  const start = Math.min(...lines.map(r => r.top)), end = Math.max(...lines.map(r => r.bottom));
  const cardWidth = Math.min(size.width, width(bounds));
  const left = clamp(anchor.left, MARGIN, bounds.right - cardWidth);
  // The native colour picker follows the word horizontally, sometimes one
  // frame later. Prefer a full row clear of its entire path to a side pocket.
  let upper = start - GAP, lower = end + GAP;
  for (const r of controls) {
    if (r.top < start && r.bottom >= start - 2 * GAP) upper = Math.min(upper, r.top - GAP);
    if (r.bottom > end && r.top <= end + 3 * GAP) lower = Math.max(lower, r.bottom + GAP);
  }
  // The picker can still be entering, or sitting to the side near a corner.
  // Allow for the default two rows below in that case. The real boxes always
  // take precedence and the reservation never blocks a tight viewport.
  if ((upper === start - GAP && lower === end + GAP) || controls.some(r => r.top < end && r.bottom > start)) {
    const reserve = end + 3 * GAP + Math.max(66, ...controls.filter(r => r.top < end && r.bottom > start).map(height));
    if (bounds.bottom - reserve >= (size.minHeight ?? 72)) lower = Math.max(lower, reserve);
  }
  const band = (above: boolean) => {
    const available = above ? upper - bounds.top : bounds.bottom - lower;
    const maxHeight = Math.min(size.height, available);
    const top = above ? upper - maxHeight : lower;
    const rect = { left, top, right: left + cardWidth, bottom: top + maxHeight };
    if (!valid(anchor) || !valid(rect) || !contains(bounds, rect) || cardWidth < (size.minWidth ?? 160)
      || maxHeight < (size.minHeight ?? 72) || controls.some(r => overlaps(rect, r))) return;
    return { left, top, maxWidth: cardWidth, maxHeight, above, anchor, fits: true };
  };
  const above = band(true), below = band(false);
  if (above && above.maxHeight >= preferredHeight && size.preferAbove) return above;
  if (below && below.maxHeight >= preferredHeight) return below;
  if (above && (!below || above.maxHeight >= below.maxHeight)) return above;
  if (below) return below;
  // Very small panes or a multi-line selection can leave only a side region.
  // Cover earlier selected lines only as a last resort, never native controls.
  let placed = placeSelectionPopup(anchor, size, viewport, [...controls, ...selected]);
  if (!placed.fits) placed = placeSelectionPopup(anchor, size, viewport, controls);
  return { ...placed, above: placed.top + placed.maxHeight <= anchor.top, anchor };
}
