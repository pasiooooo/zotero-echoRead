import { describe, expect, it } from "vitest";
import { navigationShortcut } from "../src/shortcuts";

function event(overrides: Record<string, unknown> = {}): KeyboardEvent {
  return { key: "[", ...overrides } as unknown as KeyboardEvent;
}
describe("reader-only navigation keys", () => {
  it.each([["[", -1], ["]", 1], ["'", 0], ["‘", 0]])("maps %s to the correct sentence action", (key, action) => {
    expect(navigationShortcut(event({ key }))).toBe(action);
  });
  it.each(["ctrlKey", "altKey", "metaKey", "shiftKey", "repeat", "isComposing", "defaultPrevented"])("ignores %s", flag => {
    expect(navigationShortcut(event({ [flag]: true }))).toBeUndefined();
  });
  it("does not hijack typing in input, search, selection or editable controls", () => {
    expect(navigationShortcut(event({ target: { closest: () => ({}) } }))).toBeUndefined();
  });
});

describe("custom shortcuts", () => {
  it("recognizes macOS Option+R even when event.key is the Option glyph", async () => {
    const { shortcutAction } = await import("../src/shortcuts");
    const { DEFAULT_SHORTCUTS } = await import("../src/profiles");
    expect(shortcutAction(event({ key: "®", code: "KeyR", altKey: true }), DEFAULT_SHORTCUTS)).toBe("toggle");
  });
  it("starts with a configurable chord, reserves Esc and rejects conflicts", async () => {
    const { shortcutAction, validateShortcuts } = await import("../src/shortcuts");
    const { DEFAULT_SHORTCUTS } = await import("../src/profiles");
    expect(shortcutAction(event({ key: "r", altKey: true }), DEFAULT_SHORTCUTS)).toBe("toggle");
    expect(shortcutAction(event({ key: "Escape" }), DEFAULT_SHORTCUTS)).toBe("stop");
    expect(() => validateShortcuts({ ...DEFAULT_SHORTCUTS, previous: "]" })).toThrow();
    expect(() => validateShortcuts({ ...DEFAULT_SHORTCUTS, stop: "x" })).toThrow();
  });
});

describe("Escape exit remains available in reader controls", () => {
  it("recognizes Esc after a reader widget has prevented its default action", async () => {
    const { shortcutAction } = await import("../src/shortcuts");
    const { DEFAULT_SHORTCUTS } = await import("../src/profiles");
    expect(shortcutAction(event({ key: "Escape", defaultPrevented: true }), DEFAULT_SHORTCUTS)).toBe("stop");
  });
  it("recognizes Esc with the toolbar speed or language picker focused", async () => {
    const { shortcutAction } = await import("../src/shortcuts");
    const { DEFAULT_SHORTCUTS } = await import("../src/profiles");
    const picker = { closest: (selector: string) => selector.includes("select") ? {} : null };
    expect(shortcutAction(event({ key: "Escape", target: picker }), DEFAULT_SHORTCUTS)).toBe("stop");
  });
  it("keeps modal dismissal and IME composition separate from reader exit", async () => {
    const { shortcutAction } = await import("../src/shortcuts");
    const { DEFAULT_SHORTCUTS } = await import("../src/profiles");
    expect(shortcutAction(event({ key: "Escape", target: { closest: () => ({}) } }), DEFAULT_SHORTCUTS)).toBeUndefined();
    expect(shortcutAction(event({ key: "Escape", isComposing: true }), DEFAULT_SHORTCUTS)).toBeUndefined();
  });
});
