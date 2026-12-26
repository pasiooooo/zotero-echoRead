// SPDX-License-Identifier: AGPL-3.0-only
import { it, expect, vi } from "vitest";
import { fc, cases } from "./properties";
import { Lru, Pool } from "../src/engine";
import { RequestCache } from "../src/insight-cache";
import { mountToolbarControls, needsSecondRow, unmountToolbarControls, STACKED_CONTROLS_CLASS } from "../src/toolbar-layout";
import { placeSelectionPopup } from "../src/selection-placement";
import { CSS } from "../src/ui";

it("LRU recency agrees with a list model after each read, replacement and eviction", () => {
  for (const capacity of [-1, NaN, .5, Infinity]) expect(() => new Lru(capacity)).toThrow();
  fc.assert(fc.property(fc.nat(8), fc.array(fc.tuple(fc.nat(12), fc.boolean()), { maxLength: 120 }), (capacity, commands) => {
    const cache = new Lru<number>(capacity), list: [string, number][] = [];
    for (const [i, [key, write]] of commands.entries()) {
      const k = String(key), index = list.findIndex(item => item[0] === k);
      const item = index < 0 ? undefined : list.splice(index, 1)[0];
      if (write) { cache.set(k, i); list.push([k, i]); }
      else { expect(cache.get(k)).toBe(item?.[1]); if (item) list.push(item); }
      if (list.length > capacity) list.shift();
    }
  }), cases());
});

it("one upstream request per key survives exactly while there are subscribers", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 16 }), fc.boolean(), async (abort, clear) => {
    let finish!: (v: string) => void;
    const load = vi.fn((_key: string, _signal: AbortSignal) => new Promise<string>(resolve => { finish = resolve; }));
    const cache = new RequestCache<string, string>(2, key => key, load);
    const subscribers = abort.map(() => new AbortController());
    const results = Promise.allSettled(subscribers.map(c => cache.get("item", c.signal)));
    await Promise.resolve();
    expect(load).toHaveBeenCalledOnce();
    subscribers.forEach((c, i) => { if (abort[i]) c.abort(); });
    if (clear) cache.clear();
    const abandoned = clear || abort.every(Boolean);
    expect(load.mock.calls[0][1].aborted).toBe(abandoned);
    finish("done");
    expect((await results).map(r => r.status)).toEqual(abort.map(a => a || clear ? "rejected" : "fulfilled"));
    expect(cache.peek("item")).toBe(abandoned ? undefined : "done");
  }), cases());
});

it("cancelled queue entries cannot consume capacity or run later", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 8 }), fc.array(fc.boolean(), { minLength: 9, maxLength: 32 }),
    async (limit, cancelled) => {
      const pool = new Pool(limit), started: number[] = [];
      let active = 0, peak = 0;
      const controllers = cancelled.map(() => new AbortController());
      const all = Promise.allSettled(controllers.map((c, i) => pool.run(async () => {
        started.push(i); peak = Math.max(peak, ++active); await Promise.resolve(); active--; return i;
      }, c.signal)));
      controllers.forEach((c, i) => { if (cancelled[i]) c.abort(); });
      const results = await all;
      expect(peak).toBeLessThanOrEqual(limit);
      expect(started).toEqual(cancelled.flatMap((drop, i) => drop ? [] : [i]));
      expect(results.map(r => r.status)).toEqual(cancelled.map(a => a ? "rejected" : "fulfilled"));
    }), cases(24));
});

it("1.4.0/1 case-toolbar-wrap / case-toolbar-overflow — overflow, hidden tabs and hysteresis respect geometry and leave document flow unchanged", () => {
  expect(CSS.split("." + STACKED_CONTROLS_CLASS + "{")[1].split("}")[0]).toContain("position:absolute");
  fc.assert(fc.property(fc.nat(1200), fc.integer({ min: 1, max: 470 }), fc.nat(1800), fc.boolean(),
    (native, controls, available, previous) => {
      const stacked = needsSecondRow(available, native, controls, previous);
      const slack = available - native - controls;
      expect(stacked).toBe(available === 0 ? previous : slack < (previous ? 28 : 16));
      expect(needsSecondRow(available, native, controls, stacked)).toBe(stacked);
    }), cases());
});

it("1.3.5/1 case-startup — startup mounts before native controls and teardown removes only its own nodes", () => {
  fc.assert(fc.property(fc.boolean(), fc.boolean(), fc.array(fc.string(), { maxLength: 10 }), (custom, end, names) => {
    const trailing = [...names], controls = { remove: vi.fn() };
    const section = { append: vi.fn(), classList: { contains: () => true }, childElementCount: 0, remove: vi.fn() };
    const slot = { append: vi.fn() }, toolbar = { append: vi.fn() };
    const doc = { createElement: () => section, querySelector: (s: string) => s === ".toolbar .custom-sections" ? custom && slot
      : s === ".toolbar .end" ? end && { prepend: () => trailing.unshift("controls") } : toolbar };
    const node = controls as unknown as HTMLElement;
    expect(mountToolbarControls(doc as unknown as Document, node)).toBe(true);
    if (custom) {
      expect(slot.append).toHaveBeenCalledWith(section); expect(section.append).toHaveBeenCalledWith(controls);
      Object.assign(node, { parentElement: section });
    }
    expect(trailing).toEqual(!custom && end ? ["controls", ...names] : names);
    expect(toolbar.append).toHaveBeenCalledTimes(Number(!custom && !end));
    unmountToolbarControls(node);
    expect(section.remove).toHaveBeenCalledTimes(Number(custom)); expect(controls.remove).toHaveBeenCalledOnce();
  }), cases(24));
});

it("1.1.0/2 case-popup-layout — every displayed popup fits the viewport and avoids obstacles, including native toolbars", () => {
  const rect = fc.tuple(fc.nat(900), fc.nat(700), fc.nat(200), fc.nat(100)).map(([left, top, w, h]) =>
    ({ left, top, right: left + w + 1, bottom: top + h + 1 }));
  fc.assert(fc.property(rect, fc.array(rect, { maxLength: 6 }), fc.nat(1200), fc.nat(900), (anchor, obstacles, width, height) => {
    const p = placeSelectionPopup(anchor, { width: 420, height: 260 }, { width, height }, obstacles);
    if (!p.fits) { expect(p.maxWidth + p.maxHeight).toBe(0); return; }
    const right = p.left + p.maxWidth, bottom = p.top + p.maxHeight;
    expect(p.left >= 12 && p.top >= 12 && right <= width - 12 && bottom <= height - 12).toBe(true);
    for (const r of [anchor, ...obstacles]) expect(right <= r.left || r.right <= p.left || bottom <= r.top || r.bottom <= p.top).toBe(true);
  }), cases(180));
});

it("0.1.1/1 — both dark palettes keep text legible on buttons, fields and translucent panels", () => {
  const palettes = CSS.match(/--l4r-ink:#[\da-f]{6};[^}]+color-scheme:dark/gu)!;
  expect(palettes).toHaveLength(2);
  const luminance = (rgb: number[]) => rgb.reduce((sum, byte, i) => {
    const c = byte / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0.05);
  fc.assert(fc.property(fc.constantFrom(...palettes), fc.constantFrom("ink", "muted"),
    fc.constantFrom("button", "field", "paper", "glass"), fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255)),
    (palette, foreground, background, page) => {
      const color = (key: string) => {
        const css = palette.split("--l4r-" + key + ":")[1].split(";")[0];
        if (css.startsWith("#")) return css.slice(1).match(/../gu)!.map(hex => parseInt(hex, 16));
        const rgba = css.slice(5, -1).split(",").map(Number);
        return page.map((byte, i) => byte + (rgba[i] - byte) * rgba[3]);
      };
      expect(luminance(color(foreground)) / luminance(color(background))).toBeGreaterThanOrEqual(4.5);
    }), cases(100));
});
