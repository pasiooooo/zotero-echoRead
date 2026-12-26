// SPDX-License-Identifier: AGPL-3.0-only
import { languageCode } from "./profiles";
import { cancelled } from "./http";

let cached = new Set(["en", "zh"]);
export const knownLanguages = () => [...cached].sort();
export async function itemLanguage(itemID: number): Promise<string> {
  const item = await Zotero.Items.getAsync(itemID);
  const parent = item?.parentID ? await Zotero.Items.getAsync(item.parentID) : undefined;
  return parent?.getField("language") || item?.getField("language") || "";
}
export async function scanLanguages(signal: AbortSignal, update: (languages: string[]) => void): Promise<void> {
  const found = new Set(["en", "zh"]);
  for (const library of Zotero.Libraries.getAll()) {
    cancelled(signal);
    const search = new Zotero.Search(); search.libraryID = library.libraryID;
    search.addCondition("deleted", "false");
    search.addCondition("itemType", "isNot", "attachment");
    const ids = await search.search();
    for (let i = 0; i < ids.length; i += 100) {
      cancelled(signal);
      const items = (await Zotero.Items.getAsync(ids.slice(i, i + 100))).filter((item: any) => item.isRegularItem() && !item.deleted);
      // getAsync loads primary data only for unopened libraries. Load metadata, not notes/PDFs.
      await Zotero.Items.loadDataTypes(items, ["itemData"]);
      cancelled(signal);
      for (const item of items) {
        const code = languageCode(item.getField("language"));
        if (code) found.add(code);
      }
      const previous = cached.size;
      cached = new Set([...cached, ...found]); if (cached.size !== previous) update(knownLanguages());
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  const changed = cached.size !== found.size || [...cached].some(code => !found.has(code));
  cached = found; if (changed) update(knownLanguages());
}
