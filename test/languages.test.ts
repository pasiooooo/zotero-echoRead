import { afterEach, describe, expect, it, vi } from "vitest";
import { scanLanguages } from "../src/languages";

afterEach(() => vi.unstubAllGlobals());
describe("metadata-only cross-library language discovery", () => {
  it("loads only itemData before reading an unopened library's language fields", async () => {
    let loaded = false;
    const item = { isRegularItem: () => true, deleted: false, getField: () => { if (!loaded) throw new Error("itemData not loaded"); return "French"; } };
    const loadDataTypes = vi.fn(async (_items: unknown[], types: string[]) => { expect(types).toEqual(["itemData"]); loaded = true; });
    vi.stubGlobal("Zotero", { Libraries: { getAll: () => [{ libraryID: 2 }] },
      Search: class { libraryID = 0; addCondition() {} async search() { return [1]; } },
      Items: { getAsync: async () => [item], loadDataTypes } });
    const update = vi.fn();
    await scanLanguages(new AbortController().signal, update);
    expect(loadDataTypes).toHaveBeenCalledTimes(1); expect(update).toHaveBeenCalledWith(expect.arrayContaining(["fr"]));
  });
  it("does not load another library after cancellation", async () => {
    const search = vi.fn(); const controller = new AbortController(); controller.abort();
    vi.stubGlobal("Zotero", { Libraries: { getAll: () => [{ libraryID: 2 }] }, Search: search });
    await expect(scanLanguages(controller.signal, () => {})).rejects.toThrow(/cancel/i);
    expect(search).not.toHaveBeenCalled();
  });
});
