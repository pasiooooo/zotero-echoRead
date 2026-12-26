import { describe, expect, it } from "vitest";
import { fc, cases } from "./properties";
import { canKeepSelectionSpace, placeSelectionPopup, selectionSpace, type SelectionPopupPlacement } from "../src/selection-placement";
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

describe("stable selection space", () => {
  const word = { width: 232, height: 580, minWidth: 72, minHeight: 36, preferAbove: true };
  const dictionary = { ...word, width: 488, minWidth: 220, minHeight: 122 };
  const pane = { width: 1440, height: 902 };
  const rock = { left: 278, top: 137, right: 335, bottom: 161 };
  const picker = { left: 208, top: 181, right: 406, bottom: 247 };
  const next = { left: 343, top: 133, right: 470, bottom: 161 };
  const moved = { ...picker, left: 307, right: 505 };

  it.each([word, dictionary])("keeps a $width px panel on its first edge as the picker catches up", size => {
    const initial = selectionSpace(rock, [rock], [], pane, size, size === word ? 96 : 500);
    const mounted = selectionSpace(rock, [rock], [picker], pane, size, size === word ? 96 : 500);
    safe(initial, [rock, picker, moved], pane); safe(mounted, [rock, picker, moved], pane);
    expect(initial.above).toBe(size === word);
    expect(canKeepSelectionSpace(initial, rock, pane, [picker])).toBe(true);
    expect(canKeepSelectionSpace(initial, next, pane, [next, picker])).toBe(true);
    expect(canKeepSelectionSpace(initial, next, pane, [next, moved])).toBe(true);
    expect(canKeepSelectionSpace(initial, next, { ...pane, height: pane.height - 34 }, [moved])).toBe(true);
    expect(canKeepSelectionSpace(initial, next, { width: 360, height: 500 }, [moved])).toBe(false);
    expect(canKeepSelectionSpace(initial, { ...next, top: 168, bottom: 196 }, pane, [moved])).toBe(false);
    const covered = rectangle(initial);
    expect(canKeepSelectionSpace(initial, next, pane, [covered])).toBe(false);
    const shifted = selectionSpace(next, [next], [covered], pane, size);
    safe(shifted, [next, covered], pane);
  });

  it("reserves the narrow reader's toolbar path before it moves from the side to below the line", () => {
    const narrow = { width: 390, height: 902 };
    const text = { left: 84, top: 52, right: 99, bottom: 58 };
    const side = { left: 119, top: 22, right: 317, bottom: 88 };
    const below = { left: 20, top: 78, right: 218, bottom: 144 };
    const initial = selectionSpace(text, [text], [side], narrow, dictionary, 500);
    safe(initial, [text, side, below], narrow);
    expect(canKeepSelectionSpace(initial, { ...text, left: 100, right: 132 }, narrow, [below])).toBe(true);
  });

  it("uses a scrollable side region if a tall selection leaves no usable row", () => {
    const lines = [{ left: 260, top: 15, right: 450, bottom: 580 }];
    const side = selectionSpace(anchor, lines, [], viewport, word, 96);
    safe(side, [...lines, anchor]);
  });

  it("keeps every reserved extent within the pane and clear of the native controls", () => {
    fc.assert(fc.property(fc.integer({ min: 190, max: 1700 }), fc.integer({ min: 130, max: 1080 }),
      fc.nat(2000), fc.nat(2000), fc.nat(2000), fc.nat(2000), fc.boolean(),
      (width, height, x, y, tx, ty, entry) => {
        const left = x % (width - 40), top = y % (height - 20);
        const target = { left, top, right: left + 40, bottom: top + 20 };
        const bar = { left: tx % width, top: ty % height, right: tx % width + 198, bottom: ty % height + 66 };
        const bounds = { width, height };
        const result = selectionSpace(target, [target], [bar], bounds, entry ? dictionary : word, entry ? 500 : 96);
        if (result.fits) safe(result, [target, bar], bounds);
      }), cases(240));
  });
});
