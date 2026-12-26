// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDictionary, chooseDictionary, clearDictionary, companion, lookupEntry, lookupRecording, recordingReferences, usableDictionary } from "../src/dictionary";
import type { PronunciationDictionary } from "../src/types";

const source = { kind: "folder", accent: "us", audio: "/voices" } as const;
const join = (...parts: string[]) => parts.join("/");
const mp3 = () => { const bytes = new Uint8Array(100); bytes.set([73, 68, 51]); return bytes; };
const wav = () => { const bytes = new Uint8Array(80); bytes.set(new TextEncoder().encode("RIFF....WAVE")); return bytes; };
afterEach(() => { clearDictionary(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("local pronunciation libraries", () => {
  it("pairs matching names or the sole pair in a folder without guessing between editions", () => {
    expect(companion("C:\\Lib\\edition.MDX", ["C:\\Lib\\edition.mdx", "edition.MDD", "other.mdd"])).toBe("edition.MDD");
    expect(companion("A.mdx", ["A.mdx", "Volume.mdd", "about.txt"])).toBe("Volume.mdd");
    expect(companion("A.mdx", ["A.mdx", "part1.mdd", "part2.mdd"])).toBeUndefined();
    expect(companion("A.mdx", ["A.mdx", "B.mdx", "sound.mdd"])).toBeUndefined();
  });

  it.each(["https://example.test/voices", "//server/share", "\\\\server\\share", "relative", "file:///data", "/a/../b", "D:\\a\\..\\b", "C:audio", "/x\0"])("does not open %j", async audio => {
    const stat = vi.fn();
    vi.stubGlobal("IOUtils", { stat });
    await expect(checkDictionary({ ...source, audio })).rejects.toThrow();
    expect(stat).not.toHaveBeenCalled();
  });
  it("requires a real local MDX/MDD pair with a supported accent", () => {
    const pair = { kind: "mdict", accent: "uk", index: "D:\\A.mdx", audio: "D:\\B.mdd" } as const;
    expect(usableDictionary(pair)).toBe(true);
    expect(usableDictionary({ ...pair, audio: "D:\\B.html" })).toBe(false);
    expect(usableDictionary({ ...pair, index: "https://example.test/A.mdx" })).toBe(false);
    expect(usableDictionary({ ...pair, accent: "other" } as unknown as PronunciationDictionary)).toBe(false);
  });
  it("asks for the archive when ambiguous and leaves the choice unset on cancel", async () => {
    const files = ["/d/A.mdx", "/d/voice.mdd", "/d/A.mdx", ""], requests: string[] = [];
    class Picker {
      init() {} appendFilter(_title: string, filter: string) { requests.push(filter); }
      file = files.shift(); returnCancel = 1; async show() { return this.file ? 0 : 1; }
    }
    vi.stubGlobal("ChromeUtils", { importESModule: () => ({ FilePicker: Picker }) });
    vi.stubGlobal("IOUtils", { getChildren: async () => ["/d/A.mdx", "/d/B.mdd", "/d/voice.mdd"] });
    vi.stubGlobal("PathUtils", { parent: () => "/d" });
    const dialog = () => chooseDictionary({} as Window, "mdict", "uk", { index: "MDX", audio: "MDD", folder: "Folder" });
    expect(await dialog()).toEqual({ kind: "mdict", index: "/d/A.mdx", audio: "/d/voice.mdd", accent: "uk" });
    expect(await dialog()).toBeUndefined();
    expect(requests).toEqual(["*.mdx", "*.mdd", "*.mdx", "*.mdd"]);
  });
  it("parses only inert, local headword references and respects accent order", async () => {
    const html = [
      "sound://breProns/rock_1.mp3", "sound://EXAProns/rock_123.mp3", "sound://ameProns/rocket.mp3",
      "sound://ameProns%2Frock_2.mp3", "sound://%ZZ", "sound://../rock.mp3", "sound://%2E%2E%2frock.mp3",
      "sound://http%3A//invalid.test/rock.mp3", "sound://us/rock.exe", "https://invalid.test/rock.mp3",
      "sound://sentences/rock_1.mp3", "sound://breProns/rock_1.mp3"
    ].map(value => '<a href="' + value + '">test</a>').join("");
    const refs = recordingReferences(html, "Rock", "us");
    expect(refs).toEqual([{ key: "ameProns/rock_2.mp3", accent: "us" }, { key: "breProns/rock_1.mp3", accent: "uk" }]);
    const archive = { locateBytes: vi.fn(() => ({ data: mp3() })) };
    const recording = await lookupEntry({ lookup: () => ({ definition: html }) }, archive, "rock", "uk");
    expect(recording?.accent).toBe("uk"); expect(recording?.audio.type).toBe("audio/mpeg");
    expect(archive.locateBytes).toHaveBeenCalledExactlyOnceWith("breProns/rock_1.mp3");
  });
  it("never follows cyclic redirects or invents a clip for them", async () => {
    const archive = { locateBytes: vi.fn(() => ({ data: mp3() })) };
    const index = { lookup: () => ({ definition: "@@@LINK=rock" }) };
    expect(await lookupEntry(index, archive, "rocks", "uk")).toBeUndefined();
    expect(await lookupEntry(index, archive, "rock", "us")).toBeUndefined();
    expect(archive.locateBytes).not.toHaveBeenCalled();
  });
  it("uses the labelled head's actual IPA recordings, including numeric names, before falling back", async () => {
    const entry = (word: string) => '<div class="Head"><span class="HWD">' + word + '</span>'
      + '<a class="PronCodes" href="sound://breProns/084.mp3">IPA</a>'
      + '<a class="speaker" href="sound://ameProns/802.mp3">IPA</a></div>';
    const index = { lookup: (key: string) => ({ definition: key === "Edmonton" ? entry("Edmonton") : null }) };
    const archive = { locateBytes: vi.fn(() => ({ data: mp3() })) };
    expect(await lookupEntry(index, archive, "Edmonton", "us", false)).toBeUndefined();
    const clip = await lookupEntry(index, archive, "Edmonton", "us");
    expect(clip?.accent).toBe("us"); expect(archive.locateBytes).toHaveBeenCalledOnce();
    const alternative = await clip?.alternative?.();
    expect(alternative?.accent).toBe("uk"); expect(await clip?.alternative?.()).toBe(alternative);
    expect(archive.locateBytes).toHaveBeenCalledTimes(2);
    expect((await lookupEntry(index, archive, "EDMONTON", "uk"))?.accent).toBe("uk");
    expect(recordingReferences(entry("Other"), "edmonton", "us", true)).toEqual([]);
    expect(recordingReferences(entry("Edmonton").replace("breProns", "exaProns").replace("ameProns", "../other"), "edmonton", "us", true)).toEqual([]);
  });
  it("honors exact recordings of an inflection or adverb in either accent ahead of a preferred base", async () => {
    const index = { lookup: (key: string) => ({ definition: ({
      rapidly: "@@@LINK=rapid", rapid: '<a href="sound://uk/ld41rapidly.mp3">IPA</a><a href="sound://us/rapid.mp3">IPA</a>',
      rocks: "@@@LINK=rock", rock: '<a href="sound://uk/rocks.mp3">IPA</a><a href="sound://us/rock.mp3">IPA</a>'
    } as Record<string, string>)[key] || null }) };
    const archive = { locateBytes: vi.fn(() => ({ data: wav() })) };
    for (const word of ["rapidly", "rocks"]) {
      const clip = await lookupEntry(index, archive, word, "us");
      expect(clip?.accent).toBe("uk"); expect(clip?.baseForm).toBeUndefined();
      expect(await lookupEntry(index, archive, word, "us", false)).toBeUndefined();
    }
  });
  it("requires dictionary evidence for a derivative and never reads unrelated redirects", async () => {
    const dictionary = (derivative: string) => ({ lookup: (key: string) => ({ definition:
      key === "seismologists" ? "@@@LINK=seismology" : key === "seismology" ?
        '<span class="DERIV">' + derivative + '</span><a href="sound://uk/seismology.mp3">IPA</a>' : null }) });
    const archive = { locateBytes: () => ({ data: mp3() }) };
    expect(await lookupEntry(dictionary("other"), archive, "seismologists", "us")).toBeUndefined();
    const result = await lookupEntry(dictionary("seismologist"), archive, "seismologists", "us");
    expect(result).toMatchObject({ accent: "uk", baseForm: "seismology" });
  });
  it.each([
    ["studies", "study"], ["plates", "plate"], ["children", "child"], ["written", "write"], ["mice", "mouse"],
    ["went", "go"], ["knives", "knife"], ["walking", "walk"], ["bigger", "big"], ["higher", "high"], ["largest", "large"],
    ["ran", "run"], ["happiest", "happy"], ["tried", "try"], ["closely", "close"], ["using", "use"], ["tied", "tie"],
    ["running", "run"], ["fault’s", "fault"], ["modelled", "model"], ["analyses", "analysis"]
  ])("can resolve %s to %s when no exact audio exists", async (word, baseForm) => {
    const index = { lookup: (key: string) => ({ definition: key === baseForm ? '<a href="sound://uk/' + key + '.mp3">IPA</a>' : null }) };
    const archive = { locateBytes: () => ({ data: mp3() }) };
    expect(await lookupEntry(index, archive, word, "us", false)).toBeUndefined();
    expect(await lookupEntry(index, archive, word, "us")).toMatchObject({ accent: "uk", baseForm });
  });
  it.each(["US", "IT", "red", "thing", "teacher", "spring", "during", "species", "family"])("does not invent a stem for %s", async word => {
    const lookup = vi.fn(() => ({ definition: null }));
    await lookupEntry({ lookup }, { locateBytes: vi.fn() }, word, "us");
    expect(lookup.mock.calls.length).toBe(word.toUpperCase() === word ? 1 : 2);
  });
  it("separates strict and expanded lookups sharing a folder and falls back to the other accent", async () => {
    vi.stubGlobal("PathUtils", { join });
    vi.stubGlobal("IOUtils", { exists: async (key: string) => key.endsWith("/uk/study.mp3"), read: async () => mp3() });
    const [expanded, strict] = await Promise.all([
      lookupRecording(source, "studies", "en"), lookupRecording(source, "studies", "en", false)
    ]);
    expect(expanded).toMatchObject({ baseForm: "study", accent: "uk" }); expect(strict).toBeUndefined();
  });
  it("skips a bad clip and uses the actual accent of the available recording", async () => {
    const definition = '<a href="sound://us/air.mp3"></a><a href="sound://uk/air.wav"></a>';
    const index = { lookup: () => ({ definition }) };
    const archive = { locateBytes: (key: string) => ({ data: key.endsWith("wav") ? wav() : new Uint8Array(70) }) };
    const result = await lookupEntry(index, archive, "air", "us");
    expect(result?.accent).toBe("uk"); expect(result?.audio.type).toBe("audio/wav");
  });
  it.each(["../test", "apple/pear", "one two", "日本", "US:", "COM1", "con", "nul", "x".repeat(81)])("never constructs a filename from %j", async word => {
    const exists = vi.fn();
    vi.stubGlobal("PathUtils", { join }); vi.stubGlobal("IOUtils", { exists });
    expect(await lookupRecording(source, word, "en")).toBeUndefined(); expect(exists).not.toHaveBeenCalled();
  });
  it("uses a bounded read, shares simultaneous work and ignores other languages", async () => {
    const read = vi.fn(async () => mp3()), exists = vi.fn(async (key: string) => key === "/voices/us/water.mp3");
    vi.stubGlobal("PathUtils", { join }); vi.stubGlobal("IOUtils", { exists, read });
    expect(await lookupRecording(source, "Water", "fr")).toBeUndefined();
    const [a, b] = await Promise.all([lookupRecording(source, "Water", "en"), lookupRecording(source, "Water", "en")]);
    expect(a?.audio.type).toBe("audio/mpeg"); expect(a).toBe(b); expect(exists).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledExactlyOnceWith("/voices/us/water.mp3", { maxBytes: 1048577 });
  });
  it("rejects an oversized or empty clip, including with a valid signature", async () => {
    const large = new Uint8Array(1048577); large.set(mp3());
    vi.stubGlobal("PathUtils", { join }); vi.stubGlobal("IOUtils", { exists: async () => true, read: async () => large });
    expect(await lookupRecording(source, "water", "en")).toBeUndefined();
  });
  it("times out slow devices and recovers after a short cooldown", async () => {
    vi.useFakeTimers();
    const read = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(mp3());
    vi.stubGlobal("PathUtils", { join }); vi.stubGlobal("IOUtils", { exists: async () => true, read });
    const stalled = lookupRecording(source, "water", "en");
    await vi.advanceTimersByTimeAsync(1100); expect(await stalled).toBeUndefined();
    expect(await lookupRecording(source, "rock", "en")).toBeUndefined(); expect(read).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(10001);
    expect((await lookupRecording(source, "rock", "en"))?.accent).toBe("us");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("never publishes a delayed lookup from a removed dictionary", async () => {
    let finish!: (value: Uint8Array) => void;
    const pending = new Promise<Uint8Array>(resolve => { finish = resolve; });
    vi.stubGlobal("PathUtils", { join }); vi.stubGlobal("IOUtils", { exists: async () => true, read: async () => pending });
    const result = lookupRecording(source, "rock", "en"); clearDictionary(); finish(mp3());
    expect(await result).toBeUndefined();
  });
});
