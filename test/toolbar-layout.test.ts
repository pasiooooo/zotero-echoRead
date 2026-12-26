import { describe, expect, it } from "vitest";
import { needsSecondRow } from "../src/toolbar-layout";

describe("reader toolbar overflow", () => {
  it("keeps the controls inline while the native toolbar still has room", () => {
    expect(needsSecondRow(1200, 620, 400, false)).toBe(false);
  });
  it("moves the controls to a second row once they would overlap native buttons", () => {
    expect(needsSecondRow(900, 620, 400, false)).toBe(true);
  });
  it("waits for clear extra room before returning inline to avoid flicker", () => {
    expect(needsSecondRow(1040, 620, 400, true)).toBe(true);
    expect(needsSecondRow(1060, 620, 400, true)).toBe(false);
  });
  it("keeps the previous layout while a background tab reports no geometry", () => {
    expect(needsSecondRow(0, 0, 0, true)).toBe(true);
    expect(needsSecondRow(0, 0, 0, false)).toBe(false);
  });
});
