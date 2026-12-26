// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkDictionary, chooseDictionary, clearDictionary, entryRecording, lookupDefinition, lookupRecording, readEntry } from "../src/dictionary";
import { assetName, parseDictionaryEntry, soundKey } from "../src/dictionary-entry";
import { entryResources, localCSS, localResources, logoPaths } from "../src/dictionary-resources";
import { libraryProblem, libraryStatus } from "../src/dictionary-status";

const mock = vi.hoisted(() => ({ mdx: vi.fn(), mdd: vi.fn() }));
vi.mock("js-mdict", () => ({ MDX: { create: mock.mdx }, MDD: { create: mock.mdd } }));
const pair = { kind: "mdict", index: "/lib/Folio.mdx", audio: "/lib/Clips.mdd", accent: "us" } as const;
const folder = { kind: "folder", audio: "/lib", accent: "us" } as const;
const titles = { folder: "Folder", index: "MDX", audio: "MDD" };
const files = [pair.index, pair.audio, "/lib/style.css", "/lib/instructions.txt"];
const english = '<div class="book"><span class="head">water</span> &amp; ice<a href="sound://us/water.mp3"></a></div>';
const clip = new Uint8Array(120); clip.set([73, 68, 51]);
const xml = (value: string) => new TextEncoder().encode(value);
const lookup = vi.fn(async (key: string): Promise<{ definition: string | null }> => ({ definition: key === "water" ? english : null }));
const locateBytes = vi.fn(async (key: string) => ({ data: key.endsWith("water.mp3") ? clip : null }));
const io = {
  getChildren: vi.fn(async (_path: string): Promise<string[]> => files),
  stat: vi.fn(async () => ({ type: "directory" })),
  exists: vi.fn(async (_path: string) => false), read: vi.fn(async () => clip)
};
let picked: string[];
beforeEach(() => {
  vi.clearAllMocks(); clearDictionary();
  mock.mdx.mockResolvedValue({ lookup }); mock.mdd.mockResolvedValue({ locateBytes });
  vi.stubGlobal("IOUtils", io);
  vi.stubGlobal("PathUtils", { parent: () => "/lib", join: (...path: string[]) => path.join("/") });
  vi.stubGlobal("Zotero", { getMainWindow: () => ({ File: { createFromFileName: async (file: string) => file } }) });
  vi.stubGlobal("ChromeUtils", { importESModule: () => ({ FilePicker: class {
    init() {} appendFilter() {} file = picked.shift(); returnCancel = 1; async show() { return this.file ? 0 : 1; }
  } }) });
});
afterEach(() => { clearDictionary(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("choosing, probing and reconnecting local dictionaries", () => {
  const pick = (kind: "folder" | "mdict" | "audio") => chooseDictionary({} as Window, kind, "us", titles, pair);
  it("matches a uniquely paired MDX and MDD identically through either chooser", async () => {
    picked = ["/lib", pair.index];
    expect(await pick("folder")).toEqual(pair);
    expect(await pick("mdict")).toEqual(pair);
    expect(io.getChildren.mock.calls).toEqual([["/lib"], ["/lib"]]);
    const decode = vi.fn(async () => {});
    const status = await checkDictionary(folder, decode);
    expect(status).toMatchObject({ source: pair, entry: "water", recorded: "water", accent: "us", decoded: true });
    expect(decode).toHaveBeenCalledOnce();
    expect(libraryStatus(status, true, true).result).toBe("verified");
    expect(libraryStatus(status, true, true, false).result).toBe("pending");
    expect(libraryStatus(status, false, false).caption[0]).toContain("本机快读未启用");
    expect(libraryStatus(status, true, false, true, false).caption[0]).toContain("划选自动发音未启用");
    expect(libraryStatus(status, true, true).caption[0]).toContain("已生效");
    await checkDictionary(pair);
    expect(mock.mdx).toHaveBeenCalledTimes(2);
  });
  it("refuses to guess between multiple MDX files and respects cancellation", async () => {
    picked = ["/lib", "/lib", "", ""];
    io.getChildren.mockResolvedValueOnce([...files, "/lib/Other.mdx"]).mockResolvedValueOnce([...files, "/lib/Other.mdd"]);
    await expect(pick("folder")).rejects.toMatchObject({ issue: "multiple" });
    expect(await pick("folder")).toBeUndefined();
    expect(await pick("folder")).toBeUndefined();
    expect(mock.mdx).not.toHaveBeenCalled();
  });
  it("allows entry-only MDX files and a later manual MDD connection", async () => {
    picked = [pair.index, "/audio/other.mdd"];
    io.getChildren.mockResolvedValueOnce([pair.index]);
    const source = (await pick("mdict"))!;
    expect(source).toEqual({ ...pair, audio: undefined });
    expect(await lookupRecording(source, "water", "en")).toBeUndefined();
    expect(await lookupDefinition(source, "water")).toMatchObject({ state: "found", entry: { text: "water & ice" } });
    expect(mock.mdd).not.toHaveBeenCalled();
    expect(await pick("audio")).toEqual({ ...pair, audio: "/audio/other.mdd" });
  });
  it("upgrades a folder saved by earlier versions at lookup without reselecting it", async () => {
    const [article, audio] = await Promise.all([lookupDefinition(folder, "water"), lookupRecording(folder, "water", "en")]);
    expect(article).toMatchObject({ state: "found", name: "Folio", entry: { key: "water", text: "water & ice" } });
    expect(audio?.accent).toBe("us");
    expect(io.getChildren).toHaveBeenCalledOnce();
    expect(mock.mdd).toHaveBeenCalledOnce(); expect(mock.mdx).toHaveBeenCalledOnce();
    expect(await lookupDefinition(folder, "missing")).toEqual({ state: "missing" });
  });
  it("checks header and decoder, distinguishes missing samples, and reports broken archives", async () => {
    const status = await checkDictionary(pair, async () => { throw new Error("undecodable"); });
    expect(status.entry).toBe("water"); expect(status.recorded).toBeUndefined();
    expect(libraryStatus(status, true, true).result).toBe("partial");
    expect((await checkDictionary(pair)).decoded).toBe(false);
    mock.mdd.mockRejectedValueOnce(new Error("bad data"));
    await expect(checkDictionary(pair)).rejects.toThrow();
    mock.mdd.mockRejectedValueOnce(new Error("removed"));
    expect((await lookupDefinition(pair, "water")).state).toBe("found");
    expect(await lookupRecording(pair, "water", "en")).toBeUndefined();
    expect(libraryProblem(new Error("private-file-name"), true)[0]).not.toContain("private-file-name");
  });
  it("does not report an empty, unrelated, or undecodable folder as connected", async () => {
    io.getChildren.mockResolvedValueOnce([]).mockResolvedValueOnce(["/lib/readme.txt"]).mockResolvedValueOnce(["/lib/test.mp3"]);
    await expect(checkDictionary(folder)).rejects.toMatchObject({ issue: "empty" });
    await expect(checkDictionary(folder)).rejects.toMatchObject({ issue: "empty" });
    await expect(checkDictionary(folder)).rejects.toMatchObject({ issue: "invalidAudio" });
  });
  it("probes the same exact recording and accent subdirectory used by playback", async () => {
    io.getChildren.mockResolvedValueOnce(["/lib/uk"]).mockResolvedValueOnce(["/lib/uk/rain.mp3"]);
    const exists = vi.fn(async (file: string) => file === "/lib/uk/rain.mp3");
    vi.stubGlobal("IOUtils", { ...io, exists });
    const result = await checkDictionary(folder, async () => {});
    expect(result).toEqual({ source: folder, recorded: "rain", accent: "uk", decoded: true });
    expect(libraryStatus(result, true, true).result).toBe("partial");
  });
  it("plays only local archive keys for a particular entry, including the alternative accent", async () => {
    expect(soundKey("sound://us%2Fwater.mp3")).toBe("us/water.mp3");
    for (const href of ["file:///uk/water.mp3", "https://invalid.test/water.mp3", "sound://%2e%2e/foo.mp3", "sound://http%3A//wrong.mp3", "sound://uk/clip.js"]) {
      expect(soundKey(href)).toBeUndefined();
      expect(await entryRecording(pair, href)).toBeUndefined();
    }
    expect(mock.mdd).not.toHaveBeenCalled();
    const jobs = ["uk/water.mp3", "uk/water.mp3", "us/water.mp3"].map(key => entryRecording(pair, key));
    expect((await Promise.all(jobs)).map(r => r?.accent)).toEqual(["uk", "uk", "us"]);
    expect(locateBytes).toHaveBeenCalledTimes(2);
    expect(io.read).not.toHaveBeenCalled();
    const old = entryRecording(pair, "uk/water.mp3"); clearDictionary();
    expect(await old).toBeUndefined();
    expect(await entryRecording({ ...pair, audio: undefined }, "uk/water.mp3")).toBeUndefined();
  });
  it("keeps pronunciation keys as data and strips general audio links", () => {
    const article = parseDictionaryEntry('<a href="sound://uk/water.mp3" class="PronCodes">IPA</a><a href="sound://ignored.mp3">ignored</a>', "water")!;
    expect(article.body[0]).toMatchObject({ tag: "a", sound: "uk/water.mp3", attrs: { class: "PronCodes" } });
    expect(article.body[1]).not.toHaveProperty("sound");
    expect(JSON.stringify(article.body)).not.toMatch(/href|sound:\/\//u);
  });
  it("drops work when the library changes and times out a stalled block read", async () => {
    const old = lookupDefinition(pair, "water"); clearDictionary();
    expect((await old).state).toBe("unavailable");
    vi.useFakeTimers();
    lookup.mockImplementationOnce(() => new Promise(() => {}));
    const pending = lookupDefinition(pair, "stalled");
    await vi.advanceTimersByTimeAsync(2600);
    expect((await pending).state).toBe("unavailable");
    expect((await lookupDefinition(pair, "water")).state).toBe("found");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("dictionary markup and bundled presentation", () => {
  it("follows bounded internal headword redirects for definitions only", async () => {
    const index = { lookup: (key: string) => ({ definition: key === "waters" ? "@@@LINK=water\r\n\0" : english }) };
    expect(await readEntry(index, "waters")).toMatchObject({ key: "water", text: "water & ice" });
    for (const target of ["loop", "../water", "https://example.invalid", "x".repeat(170)]) {
      const get = vi.fn(() => ({ definition: "@@@LINK=" + target }));
      expect(await readEntry({ lookup: get }, "loop")).toBeUndefined();
      expect(get.mock.calls.length).toBeLessThanOrEqual(2);
    }
  });
  it("preserves classes, IPA, escaped text, local links, styles and built-in images as inert data", async () => {
    const entry = parseDictionaryEntry('<link href="main.css"><style>.a{color:#369}</style><script src="LM5Switch.js"></script>' +
      '<span class="lm5ppbody"><div class="Head"><span class="HWD">tide</span> /taɪd/</div>' +
      '<span class="Sense">ebb &amp; flow <a href="entry://ocean">sea</a></span><img src="pic.png"></span>', "tide")!;
    expect(entry.longman).toBe(true); expect(entry.text).toContain("/taɪd/"); expect(entry.text).toContain("ebb & flow");
    expect(JSON.stringify(entry.body)).toContain('"link":"ocean"');
    const get = vi.fn(async (path: string) => xml(path === "main.css" ? '@font-face{font-family:book;src:url("type.woff2")}' : "data"));
    const theme = await entryResources(entry, get);
    expect(theme.css[0]).toContain("data:font/woff2;base64,"); expect(theme.css[1]).toBe(".a{color:#369}");
    expect(theme.images.get("pic.png")).toMatch(/^data:image\/png;base64,/u);
    expect(get.mock.calls.map(c => c[0]).sort()).toEqual(["LM5Switch.js", "main.css", "pic.png", "type.woff2"]);
  });
  it("never imports dictionary scripts, event attributes, links, forms, or executable content", async () => {
    const raw = '<base href="file:///"><iframe srcdoc="PRIVATE"></iframe><object>PRIVATE</object><script>PRIVATE</script><form>PRIVATE</form>' +
      '<link href="https://invalid.test/x.css"><svg><use href="PRIVATE"/></svg><button>PRIVATE</button>' +
      '<img src="file:///PRIVATE" onerror="PRIVATE"><a style="display:block;background:url(PRIVATE)" href="javascript:PRIVATE" onclick="PRIVATE">public</a>';
    const entry = parseDictionaryEntry(raw, "safe")!;
    expect(entry.text).toBe("public"); expect(JSON.stringify(entry)).not.toMatch(/PRIVATE|javascript:|iframe|onclick|file:|https:/u);
    const get = vi.fn();
    await entryResources(entry, get);
    expect(get).not.toHaveBeenCalled();
    expect(parseDictionaryEntry("<script>ignore</script>", "bad")).toBeUndefined();
    expect(parseDictionaryEntry("x".repeat(2_097_153), "bad")).toBeUndefined();
    expect(parseDictionaryEntry("<i>".repeat(56000), "bad")).toBeUndefined();
  });
  it.each(["../f.css", "%2e%2e/f.css", ".hidden.css", "c:/file.css", "//server/share", "http://invalid.test", "file:///x", "a\\\\b.css", "/root", "NUL.jpg", "bad?.png", "x\u0000.woff2", "folder/../f.css"])("rejects unsafe file %j", value => {
    expect(assetName(value)).toBeUndefined();
  });
  it("removes external imports and CSS URLs while preserving embedded font data", async () => {
    const load = vi.fn(async () => "data:image/png;base64,AA==");
    const safe = await localCSS('@import "bad.css";.a{background:url(https://invalid.test/a.jpg)}.b{src:url(data:font/truetype;base64,AA==)}', load);
    expect(safe).not.toMatch(/invalid|import|bad\.css/u); expect(safe).toContain("data:font/truetype");
    for (const css of ['.a{background:image-set("bad.jpg" 1x)}', '@im\\70ort "bad.css"', '.a{background:u\\72l("bad.jpg")}']) {
      expect(await localCSS(css, load)).toBe("");
    }
    expect(load).not.toHaveBeenCalled();
  });
  it("bounds the expanded stylesheet when the same font is used repeatedly", async () => {
    const entry = parseDictionaryEntry('<style>' + '@font-face{src:url(test.woff)}'.repeat(10) + '</style>word', "word")!;
    const get = vi.fn(async () => new Uint8Array(900_000));
    const loaded = await entryResources(entry, get);
    expect(get).toHaveBeenCalledOnce(); expect(loaded.css).toEqual([]);
  });
  it("uses only sibling sidecars, falls back to MDD and refuses unknown file types", async () => {
    class File {
      path = ""; initWithPath(path: string) { this.path = path; }
      exists() { return true; } isSymlink() { return this.path.includes("alias"); }
      isFile() { return true; } fileSize = 4;
    }
    vi.stubGlobal("Cc", { "@mozilla.org/file/local;1": { createInstance: () => new File() } });
    vi.stubGlobal("Ci", { nsIFile: 0 });
    const find = vi.fn((name: string) => ({ data: xml(name) }));
    const load = localResources(pair.index, { locateBytes: find });
    expect(await load("style.css")).toBe(clip);
    expect(await load("style.css")).toBe(clip);
    expect(await load("asset/pic.png")).toEqual(xml("asset/pic.png"));
    expect(await load("alias.woff2")).toEqual(xml("alias.woff2"));
    for (const name of ["../style.css", "random.js", "x.ini", "key.txt", "key.json", "any.mdx"]) expect(await load(name)).toBeUndefined();
    expect(io.read).toHaveBeenCalledOnce(); expect(find).toHaveBeenCalledTimes(2);
  });
  it("extracts only static geometry from a known logo variable", () => {
    expect(logoPaths("var svg_logo = '<svg id=\"x\"><path d=\"M0 0L2 1Z\" onload=\"ignored\"/><script>ignored</script><path d=\"bad()\"/></svg>';")).toEqual([
      { group: "ldoce_logo", path: "M0 0L2 1Z" }
    ]);
  });
});
