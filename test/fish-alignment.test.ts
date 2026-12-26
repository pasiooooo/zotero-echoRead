import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { buildSync } from "esbuild";
import { alignTimings, synthesize } from "../src/fish";
import { buildDocument } from "../src/document";
import { SourceUnits } from "../src/source-units";

const sentence = (text: string) => buildDocument({ content: [{ content: [{ text }] }] }, "alignment").sentences[0];
const sse = (events: unknown[]) => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("");
const fixtureClip = (s: ReturnType<typeof sentence>, events: unknown[]) => synthesize(s,
  { key: "fixture", model: "s2.1-pro-free", referenceId: "voice" }, new AbortController().signal,
  async (url, init) => {
    expect(url).toBe("https://api.fish.audio/v1/tts/stream/with-timestamp");
    expect(new Headers(init?.headers).get("model")).toBe("s2.1-pro-free");
    expect(JSON.parse(String(init?.body))).toMatchObject({ text: s.text, reference_id: "voice" });
    return new Response(sse(events));
  });

describe("Fish word boundary recovery", () => {
  it("merges timed speech fragments at original word boundaries without dividing their audio duration", () => {
    const s = sentence("The rock deforms.");
    expect(alignTimings(s, [
      { text: "The", start: 0, end: 0.1 }, { text: "rock", start: 0.1, end: 0.4 },
      { text: "de", start: 0.4, end: 0.5 }, { text: "forms.", start: 0.5, end: 0.8 }
    ])).toEqual([
      { start: 0, end: 0.1, tokenIds: [s.tokens[0].id] }, { start: 0.1, end: 0.4, tokenIds: [s.tokens[1].id] },
      { start: 0.4, end: 0.8, tokenIds: [s.tokens[2].id] }
    ]);
  });
  it("retains the last complete snapshot when a terminal alignment contains no segments", async () => {
    const s = sentence("The rock deforms.");
    const clip = await synthesize(s, { key: "fixture", model: "fixture", referenceId: "voice" }, new AbortController().signal,
      async () => new Response(sse([
        { audio_base64: "AQI=", chunk_seq: 0, alignment: { segments: [
          { text: "The", start: 0, end: 0.1 }, { text: "rock", start: 0.1, end: 0.4 }, { text: "deforms.", start: 0.4, end: 0.8 }
        ] } }, { audio_base64: "", chunk_seq: 0, alignment: { segments: [] } }
      ])));
    expect(clip.granularity).toBe("word"); expect(clip.timings).toHaveLength(3);
  });
  it("keeps a shared phrase interval when a service fragment crosses original word boundaries", () => {
    const s = sentence("The rock deforms.");
    expect(alignTimings(s, [{ text: "The ro", start: 0, end: 0.2 }, { text: "ck", start: 0.2, end: 0.4 },
      { text: "deforms.", start: 0.4, end: 0.8 }])).toEqual([
      { start: 0, end: 0.4, tokenIds: s.tokens.slice(0, 2).map(token => token.id) },
      { start: 0.4, end: 0.8, tokenIds: [s.tokens[2].id] }
    ]);
  });
  it("never recovers unverified text or divides a partly matched service phrase", () => {
    const s = sentence("The rock deforms.");
    expect(alignTimings(s, [{ text: "The sand deforms.", start: 0, end: 1 }])).toEqual([]);
    expect(alignTimings(s, [{ text: "The rock de", start: 0, end: 1 }])).toEqual([]);
  });
  it("retains real word boundaries when neighboring service intervals overlap", async () => {
    const s = sentence("The rock deforms.");
    const clip = await fixtureClip(s, [{ audio_base64: "AQI=", chunk_seq: 0, alignment: { segments: [
      { text: "The", start: 0, end: 0.3 }, { text: "rock", start: 0.25, end: 0.6 }, { text: "deforms", start: 0.58, end: 0.9 }
    ] } }]);
    expect(clip.granularity).toBe("word");
    expect(clip.timings).toEqual([
      { start: 0, end: 0.25, tokenIds: [s.tokens[0].id] }, { start: 0.25, end: 0.58, tokenIds: [s.tokens[1].id] },
      { start: 0.58, end: 0.9, tokenIds: [s.tokens[2].id] }
    ]);
  });
  it("keeps verified words after a rewritten number without guessing its timing", async () => {
    const s = sentence("At 20 percent strain, rock deforms.");
    const words = ["At", "twenty", "percent", "strain", "rock", "deforms"];
    const clip = await fixtureClip(s, [{ audio_base64: "AQI=", chunk_seq: 0, alignment: {
      segments: words.map((text, i) => ({ text, start: i * 0.2, end: (i + 1) * 0.2 }))
    } }]);
    expect(clip.granularity).toBe("word");
    expect(clip.timings.map(t => t.tokenIds)).toEqual(s.tokens.filter(t => t.text !== "20").map(t => [t.id]));
    expect(clip.timings.find(t => t.tokenIds.includes(s.tokens[4].id))).toMatchObject({ start: 0.8, end: 1 });
  });
  it("still joins fragments after a local mismatch and preserves gaps for unmatched text", () => {
    const s = sentence("At 20 percent strain, rock deforms.");
    const words = ["At", "twenty", "per", "cent", "strain", "rock", "de", "forms"];
    const timings = alignTimings(s, words.map((text, i) => ({ text, start: i, end: i + 1 })));
    expect(timings).toEqual([
      { start: 0, end: 1, tokenIds: [s.tokens[0].id] }, { start: 2, end: 4, tokenIds: [s.tokens[2].id] },
      { start: 4, end: 5, tokenIds: [s.tokens[3].id] }, { start: 5, end: 6, tokenIds: [s.tokens[4].id] },
      { start: 6, end: 8, tokenIds: [s.tokens[5].id] }
    ]);
  });
  it("merges equal starts into a shared phrase instead of inventing separate word starts", async () => {
    const s = sentence("The rock deforms.");
    const clip = await fixtureClip(s, [{ audio_base64: "AQI=", chunk_seq: 0, alignment: { segments: [
      { text: "The", start: 0, end: 0.2 }, { text: "rock", start: 0, end: 0.4 }, { text: "deforms", start: 0.4, end: 0.8 }
    ] } }]);
    expect(clip.granularity).toBe("phrase");
    expect(clip.timings).toEqual([
      { start: 0, end: 0.4, tokenIds: s.tokens.slice(0, 2).map(t => t.id) },
      { start: 0.4, end: 0.8, tokenIds: [s.tokens[2].id] }
    ]);
  });
  it("does not let a malformed or reversed local interval erase valid later words", async () => {
    const s = sentence("The rock deforms.");
    const clip = await fixtureClip(s, [{ audio_base64: "AQI=", chunk_seq: 0, alignment: { segments: [
      { text: "The", start: 0, end: 0.2 }, { text: "rock", start: 0.2, end: 0.1 }, { text: "deforms", start: 0.4, end: 0.8 }
    ] } }]);
    expect(clip.timings.map(t => t.tokenIds)).toEqual([[s.tokens[0].id], [s.tokens[2].id]]);
    expect(alignTimings(s, [
      { text: "The", start: 0.2, end: 0.3 }, { text: "rock", start: 0.1, end: 0.4 }, { text: "deforms", start: 0.5, end: 0.8 }
    ]).map(t => t.tokenIds)).toEqual([[s.tokens[0].id], [s.tokens[2].id]]);
  });
  it("keeps repeated words in source order after a mismatch and never matches inside a word", () => {
    const s = sentence("The 20 rocks touch the rock.");
    const words = ["The", "twenty", "rocks", "touch", "the", "rock"];
    expect(alignTimings(s, words.map((text, i) => ({ text, start: i, end: i + 1 }))).map(t => t.tokenIds))
      .toEqual(s.tokens.filter(t => t.text !== "20").map(t => [t.id]));
    const other = sentence("The branchpoints are stable.");
    expect(alignTimings(other, ["point", "are", "stable"].map((text, i) => ({ text, start: i, end: i + 1 }))).map(t => t.tokenIds))
      .toEqual(other.tokens.slice(2).map(t => [t.id]));
  });
  it("prefers a complete fragmented word over an earlier short word that shares its prefix", () => {
    const s = sentence("The theory works.");
    expect(alignTimings(s, [
      { text: "the", start: 0, end: 0.2 }, { text: "ory", start: 0.2, end: 0.5 }, { text: "works", start: 0.5, end: 0.8 }
    ])).toEqual([
      { start: 0, end: 0.5, tokenIds: [s.tokens[1].id] }, { start: 0.5, end: 0.8, tokenIds: [s.tokens[2].id] }
    ]);
  });
  it("recovers verified later words in an unusually large timestamp reply", () => {
    const words = Array.from({ length: 1_100 }, (_, i) => `word${i}`);
    // Documents now cut such a block into shorter sentences; the aligner must still cope with one on its own.
    const text = words.join(" ") + "."; let offset = 0;
    const tokens = words.map((word, i) => { const start = offset; offset += word.length + 1; return { id: `long:w${i}`, text: word, start, end: start + word.length }; });
    const s = { ...sentence("Placeholder."), id: "long", text, paragraphText: text, tokens, units: SourceUnits.empty(text.length) };
    const timings = alignTimings(s, words.map((text, i) => ({ text: i === 500 ? "rewritten" : text, start: i, end: i + 1 })));
    expect(timings).toHaveLength(words.length - 1);
    expect(timings.some(t => t.tokenIds.includes(s.tokens[500].id))).toBe(false);
    expect(timings.at(-1)).toEqual({ start: 1_099, end: 1_100, tokenIds: [s.tokens.at(-1)!.id] });
  });
  it("keeps completed words when the final fragment is incomplete", () => {
    const s = sentence("The rock deforms.");
    expect(alignTimings(s, [
      { text: "The", start: 0, end: 0.2 }, { text: "rock", start: 0.2, end: 0.4 }, { text: "de", start: 0.4, end: 0.5 }
    ])).toEqual([
      { start: 0, end: 0.2, tokenIds: [s.tokens[0].id] }, { start: 0.2, end: 0.4, tokenIds: [s.tokens[1].id] }
    ]);
  });
});

describe("Fish timestamp stream compatibility", () => {
  it("retains the chunk's measured offset when its correction packet omits it", async () => {
    const s = sentence("The rock deforms.");
    const clip = await fixtureClip(s, [
      { audio_base64: "AQI=", chunk_seq: 0, alignment: { segments: [{ text: "The", start: 0, end: 0.2 }] } },
      { audio_base64: "AwQ=", chunk_seq: 1, chunk_audio_offset_sec: 0.4, alignment: { segments: [{ text: "rock", start: 0, end: 0.2 }] } },
      { chunk_seq: 1, alignment: { segments: [{ text: "rock", start: 0, end: 0.2 }, { text: "deforms", start: 0.2, end: 0.5 }] } }
    ]);
    expect(clip.granularity).toBe("word");
    expect(clip.timings.map(t => ({ start: t.start, end: t.end }))).toEqual([
      { start: 0, end: 0.2 }, { start: 0.4, end: 0.4 + 0.2 }, { start: 0.4 + 0.2, end: 0.9 }
    ]);
    expect(clip.audio.size).toBe(4);
  });
  it("uses an explicit offset received before the first alignment snapshot", async () => {
    const s = sentence("The rock deforms.");
    const clip = await fixtureClip(s, [
      { audio_base64: "AQI=", chunk_seq: 1, chunk_audio_offset_sec: 0.4, alignment: null },
      { chunk_seq: 1, alignment: { segments: [{ text: "The rock deforms", start: 0, end: 0.5 }] } }
    ]);
    expect(clip.timings).toEqual([{ start: 0.4, end: 0.9, tokenIds: s.tokens.map(t => t.id) }]);
  });
  it("accepts a single-chunk timestamp stream without chunk_seq", async () => {
    const s = sentence("The rock deforms.");
    const clip = await fixtureClip(s, [{ audio_base64: "AQI=", alignment: { segments: [
      { text: "The", start: 0, end: 0.2 }, { text: "rock", start: 0.2, end: 0.4 }, { text: "deforms", start: 0.4, end: 0.8 }
    ] } }]);
    expect(clip.granularity).toBe("word"); expect(clip.timings).toHaveLength(3);
  });
  it("reads one JSON data line per packet even when blank event delimiters are absent", async () => {
    const s = sentence("The rock deforms.");
    const stream = [
      { audio_base64: "AQI=", chunk_seq: 0, alignment: { segments: [{ text: "The", start: 0, end: 0.2 }] } },
      { audio_base64: "AwQ=", chunk_seq: 0, alignment: { segments: [
        { text: "The", start: 0, end: 0.2 }, { text: "rock", start: 0.2, end: 0.4 }, { text: "deforms", start: 0.4, end: 0.8 }
      ] } }
    ].map(event => `data: ${JSON.stringify(event)}\n`).join("");
    const clip = await synthesize(s, { key: "fixture", model: "s2.1-pro-free", referenceId: "voice" }, new AbortController().signal,
      async () => new Response(stream));
    expect(clip.granularity).toBe("word"); expect(clip.timings).toHaveLength(3); expect(clip.audio.size).toBe(4);
  });
});

describe("Fish alignment work bounds", () => {
  it.each([
    { name: "a dense recovery table", sourceWords: 400, segments: 400, segmentLetters: 400, mismatch: true },
    { name: "the oversized-reply forward search", sourceWords: 1_100, segments: 1_100, segmentLetters: 300, mismatch: true },
    { name: "one very long exact phrase", sourceWords: 50_000, segments: 1, segmentLetters: 50_000, mismatch: false }
  ])("falls back promptly for $name with excessive prefix work", fixture => {
    // Run the actual aligner in a killable child: a synchronous regression must
    // fail this test instead of wedging Vitest's own event loop indefinitely.
    const program = buildSync({ stdin: { resolveDir: process.cwd(), contents: `
      import { alignTimings } from "./src/fish";
      import { SourceUnits } from "./src/source-units";
      const fixture = ${JSON.stringify(fixture)};
      const text = Array(fixture.sourceWords).fill("a").join(" ") + ".";
      const sentence = { id: "work", text, paragraphId: "work", paragraphText: text, paragraphStart: 0,
        contextComplete: true, units: SourceUnits.empty(text.length), tokens: Array.from({ length: fixture.sourceWords }, (_, i) => ({
          id: "w" + i, text: "a", start: i * 2, end: i * 2 + 1
        })) };
      const segments = Array.from({ length: fixture.segments }, (_, i) => ({
        text: "a".repeat(fixture.segmentLetters) + (fixture.mismatch ? "x" : ""), start: i, end: i + 1
      }));
      console.log(JSON.stringify({ count: alignTimings(sentence, segments).length }));
    ` }, bundle: true, write: false, platform: "node", format: "cjs", target: "es2022" }).outputFiles[0].text;
    const result = spawnSync(process.execPath, ["--input-type=commonjs"], { input: program, encoding: "utf8", timeout: 2_000 });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ count: 0 });
  });
});
