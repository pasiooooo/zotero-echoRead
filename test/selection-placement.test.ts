import { describe, expect, it } from "vitest";
import { placeSelectionPopup, type SelectionPopupPlacement } from "../src/selection-placement";
import type { ScreenRect } from "../src/zotero-adapter";

const viewport = { width: 800, height: 600 }, size = { width: 280, height: 140 };
const anchor = { left: 260, top: 220, right: 330, bottom: 240 };
const rectangle = (placement: SelectionPopupPlacement): ScreenRect => ({ left: placement.left, top: placement.top,
  right: placement.left + placement.maxWidth, bottom: placement.top + placement.maxHeight });
const overlaps = (a: ScreenRect, b: ScreenRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
function safe(placement: SelectionPopupPlacement, obstacles: ScreenRect[], bounds = viewport): void {
  expect(placement.fits).toBe(true);
  const card = rectangle(placement);
  expect(card.left).toBeGreaterThanOrEqual(12); expect(card.top).toBeGreaterThanOrEqual(12);
  expect(card.right).toBeLessThanOrEqual(bounds.width - 12); expect(card.bottom).toBeLessThanOrEqual(bounds.height - 12);
  for (const obstacle of obstacles) expect(overlaps(card, obstacle)).toBe(false);
}

describe("selection popup placement avoids native reader controls", () => {
  it("prefers the area above a word for a dictionary and yields to native controls", () => {
    const dimensions = { ...size, preferAbove: true };
    const upper = placeSelectionPopup(anchor, dimensions, viewport);
    safe(upper, [anchor]); expect(rectangle(upper).bottom).toBe(anchor.top - 10);
    const blocked = { left: 0, top: 0, right: 800, bottom: 214 };
    const lower = placeSelectionPopup(anchor, dimensions, viewport, [blocked]);
    safe(lower, [anchor, blocked]); expect(lower.top).toBe(anchor.bottom + 10);
  });
  it("places a normal card below the selected text when the space is clear", () => {
    const placement = placeSelectionPopup(anchor, size, viewport);
    safe(placement, [anchor]); expect(placement.left).toBe(anchor.left); expect(placement.top).toBe(anchor.bottom + 10);
    expect(placement.maxWidth).toBe(size.width); expect(placement.maxHeight).toBe(size.height);
  });

  it("keeps a full-size card clear of the native color toolbar below the selection", () => {
    const native = { left: 240, top: 250, right: 460, bottom: 300 };
    const placement = placeSelectionPopup(anchor, size, viewport, [native]);
    safe(placement, [anchor, native]); expect(placement.maxWidth).toBe(size.width); expect(placement.maxHeight).toBe(size.height);
    expect(placement.top + placement.maxHeight).toBeLessThanOrEqual(anchor.top - 10);
  });

  it("uses a side region when native popups occupy both the area above and below", () => {
    const native = [{ left: 200, top: 12, right: 500, bottom: 205 }, { left: 200, top: 255, right: 500, bottom: 588 }];
    const placement = placeSelectionPopup(anchor, { width: 180, height: 100 }, viewport, native);
    safe(placement, [anchor, ...native]); expect(placement.left).toBeGreaterThanOrEqual(510);
  });

  it.each([
    { left: 2, top: 2, right: 70, bottom: 22 },
    { left: 760, top: 2, right: 800, bottom: 22 },
    { left: 2, top: 570, right: 70, bottom: 595 },
    { left: 760, top: 570, right: 800, bottom: 595 }
  ])("keeps the card in the viewport near a corner: $left,$top", selected => {
    safe(placeSelectionPopup(selected, size, viewport), [selected]);
  });

  it("constrains height in a narrow split without covering selected text or its native popup", () => {
    const bounds = { width: 360, height: 240 }, selected = { left: 20, top: 95, right: 330, bottom: 115 };
    const native = { left: 90, top: 125, right: 290, bottom: 170 };
    const placement = placeSelectionPopup(selected, { width: 330, height: 200, minWidth: 160, minHeight: 60 }, bounds, [native]);
    safe(placement, [selected, native], bounds); expect(placement.maxHeight).toBeLessThan(200);
    expect(placement.maxWidth).toBeLessThanOrEqual(336); expect(placement.maxHeight).toBeGreaterThanOrEqual(60);
  });

  it("protects every selected line rather than only the final anchor line", () => {
    const lines = [0, 1, 2].map(index => ({ left: 160, top: 220 + index * 24, right: 600, bottom: 238 + index * 24 }));
    const selected = lines.at(-1)!, native = { left: 220, top: 300, right: 460, bottom: 345 };
    const placement = placeSelectionPopup(selected, { width: 300, height: 180 }, viewport, [...lines, native]);
    safe(placement, [...lines, native]);
  });

  it("reports no fit rather than overlapping controls or putting the card outside the viewport", () => {
    const blocked = { left: 0, top: 0, right: 800, bottom: 600 };
    const placement = placeSelectionPopup(anchor, size, viewport, [blocked]);
    expect(placement.fits).toBe(false); expect(placement.maxWidth).toBe(0); expect(placement.maxHeight).toBe(0);
    expect(placeSelectionPopup(anchor, size, { width: 120, height: 80 }).fits).toBe(false);
  });

  it("repositions when the native toolbar appears and changes size after the initial layout", () => {
    const initial = placeSelectionPopup(anchor, size, viewport);
    const native = { left: initial.left, top: initial.top, right: initial.left + 240, bottom: initial.top + 60 };
    const next = placeSelectionPopup(anchor, size, viewport, [native]);
    safe(next, [anchor, native]); expect(next).not.toEqual(initial);
  });

  it("ignores empty or invalid offscreen obstacles and preserves short cards' natural size", () => {
    const small = { width: 90, height: 48 };
    const placement = placeSelectionPopup(anchor, small, viewport, [
      { left: -200, top: -200, right: -100, bottom: -100 }, { left: 1, top: 1, right: 1, bottom: 1 },
      { left: NaN, top: 1, right: 100, bottom: 100 }
    ]);
    safe(placement, [anchor]); expect(placement.maxWidth).toBe(90); expect(placement.maxHeight).toBe(48);
  });
});
