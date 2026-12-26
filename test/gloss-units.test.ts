// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { buildDocument } from "../src/document";
import { glossUnits, phraseIndex, phraseKeys, preferredPhrases } from "../src/gloss-units";
import { analyze, parseInsight } from "../src/translation";
import { IncrementalTranslation } from "../src/incremental-translation";
import { createProviders } from "../src/providers";
import { defaultConfig } from "../src/profiles";

const sentence = (text: string) => buildDocument({ content: [{ content: [{ text }] }] }, "source").sentences[0];
const spans = (text: string, terms?: string[]) => glossUnits(sentence(text), true, terms).filter(u => u.ids.length > 1).map(u => u.token.text);
const config = { key: "test", model: "fixture", baseUrl: "https://example.test/v1", glossMode: "phrase" as const, targetLanguage: "zh" };
const signal = () => new AbortController().signal;
const frame = (chunk: string) => "data: " + JSON.stringify({ choices: [{ delta: { content: chunk } }] }) + "\n\n";

describe("source-aware phrase grouping", () => {
  it.each([
    ["We take into account the total cost.", "take into account"],
    ["They carried out six experiments.", "carried out"],
    ["She switched off the lights.", "switched off"],
    ["The density of carbon dioxide varies.", "carbon dioxide"],
    ["This is consistent with our measurements.", "consistent with"],
    ["They repeated three case studies in different places.", "case studies"],
    ["We repeated the studies in different places.", ""],
    ["She boiled down the evidence.", "boiled down"],
    ["His efforts paid off yesterday.", "paid off"],
    ["The air rose above the cup.", "rose above"],
    ["We observed several blood vessels.", "blood vessels"],
    ["The refractive indices varied considerably.", "refractive indices"],
    ["The molecular weight changed.", "molecular weight"],
    ["All of a sudden the lights dimmed.", "All of a sudden"],
    ["The researchers shed light on these changes.", "shed light on"],
    ["We measured the slip deficit.", "slip deficit"],
    ["The observed fluid injection rates varied.", "fluid injection"],
    ["It was a state-of-the-art sensor.", "state-of-the-art"],
    ["The analyst reviewed, in detail, the records.", "in detail"],
    ["We saw a fault, gouge marks and debris.", ""],
    ["We observed seismic waves yesterday.", "seismic waves"],
    ["We based estimates on a confidence interval.", "confidence interval"],
    ["The speed of light remains constant.", "speed of light"],
    ["Measure the signal-to-noise ratio now.", "signal-to-noise ratio"],
    ["The observed pore pressure diffusion was slow.", "pore pressure diffusion"],
    ["The contents gave rise to a new idea.", "gave rise to"],
    ["She will look the address up tomorrow.", ""],
    ["She turned, off balance, and stumbled.", ""],
    ["We plotted the data against time.", ""],
    ["Many birds fly slowly over water.", ""],
    ["Carbon dioxide.", ""]
  ])("chooses contiguous source words in %s", (text, expected) => {
    const target = sentence(text);
    expect(spans(text)).toEqual(expected ? [expected] : []);
    expect(glossUnits(target, true).flatMap(part => part.ids)).toEqual(target.tokens.map(t => t.id));
    expect(glossUnits(target, false).every(part => part.ids.length === 1)).toBe(true);
  });

  it("limits custom terms, prefers a configured span, and ignores punctuation crossing a clause", () => {
    expect(preferredPhrases([" Slip   deficit ", "SLIP DEFICIT", "one", "bad.words", "x y z a b c d e f"])).toEqual(["slip deficit"]);
    expect(preferredPhrases(Array.from({ length: 100 }, (_, i) => "fault " + i))).toHaveLength(64);
    expect(spans("We compare pore pressure diffusion.", ["pore pressure"])).toEqual(["pore pressure"]);
    expect(spans("We saw a slip, deficit or no deficit.", ["slip deficit"])).toEqual([]);
    expect(spans("We compare pore pressure diffusion.", ["pressure diffusion"])).toEqual(["pressure diffusion"]);
    expect(spans("We compare pore pressure, diffusion and gravity.", ["pore pressure diffusion"])).toEqual(["pore pressure"]);
  });

  it("matches more than one expression without custom terms", () => {
    expect(spans("The hot air rose above the cup.")).toEqual(["hot air", "rose above"]);
    expect(spans("This is related to the slip deficit.")).toEqual(["related to", "slip deficit"]);
  });

  it("recognizes paper-defined initialisms locally and keeps the match within its paragraph", () => {
    const example = "We collected a transient acoustic profile yesterday.";
    const context = "The transient acoustic profile (TAP) was chosen. ";
    const sample = { ...sentence(example), paragraphText: context + example, paragraphStart: context.length };
    const terms = (target: typeof sample) => glossUnits(target, true).filter(x => x.ids.length > 1).map(x => x.token.text);
    expect(terms(sample)).toContain("transient acoustic profile");
    expect(terms({ ...sample, paragraphText: "TAP (transient acoustic profile) " + example })).toContain("transient acoustic profile");
    expect(terms({ ...sample, paragraphText: context.replace("TAP", "TAQ") + example })).not.toContain("transient acoustic profile");
    expect(terms({ ...sample, paragraphText: example })).not.toContain("transient acoustic profile");
    expect(terms({ ...sample, paragraphText: context.replace("transient", "transient,") + example })).not.toContain("transient acoustic profile");
    expect(glossUnits(sample, true, ["acoustic profile"]).filter(x => x.ids.length > 1).map(x => x.token.text)).toEqual(["acoustic profile"]);
    expect(glossUnits(sample, false).every(x => x.ids.length === 1)).toBe(true);
  });

  it("numbers exact repeats and refuses an ambiguous occurrence", () => {
    const target = sentence("We saw the light near the light.");
    expect(phraseKeys(target.tokens)).toEqual(["We", "saw", "the#1", "light#1", "near", "the#2", "light#2"]);
    const index = phraseIndex(target);
    expect(index("light")).toBeUndefined(); expect(index("the light")).toBeUndefined();
    expect(index("the#2 light#2")).toEqual(target.tokens.slice(5).map(t => t.id));
    expect(index("saw the")).toEqual(target.tokens.slice(1, 3).map(t => t.id));
    expect(index("light#2 the#1")).toBeUndefined();
  });
  it.each([true, false])("accepts an additional AI phrase in the existing request, streaming %s", async streaming => {
    const target = sentence("This transient acoustic profile changed.");
    const reply = { translation: "这个瞬态声学剖面发生了变化。", glosses: { This: "这个", "transient acoustic profile": "瞬态声学剖面", changed: "变化" } };
    const content = JSON.stringify(reply), progress = vi.fn();
    const fetcher = vi.fn(async (_: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)), source = JSON.parse(request.messages[1].content);
      expect(Object.values(source.glosses)).toEqual(["This", "transient", "acoustic", "profile", "changed"]);
      expect(request.messages[0].content).toContain("technical terms");
      return streaming ? new Response([...content].map(frame).join("") + "data: [DONE]\n\n")
        : new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    });
    const value = await analyze(target, config, signal(), fetcher, 1, streaming ? progress : undefined);
    expect(value.glosses[1]).toEqual({ tokenIds: target.tokens.slice(1, 4).map(t => t.id), meaning: "瞬态声学剖面" });
    expect(value.glosses.flatMap(g => g.tokenIds)).toEqual(target.tokens.map(t => t.id));
    expect(fetcher).toHaveBeenCalledOnce();
    if (streaming) expect(progress.mock.calls.at(-1)![0]).toEqual(value);
  });

  it("can bind a provider's own technical term without a configured entry, independent of order", () => {
    const target = sentence("The fault gouge was dry.");
    const data = { translation: "断层泥是干的。", glosses: { dry: "干燥", "fault gouge": "断层泥", "gouge was": "重叠", elsewhere: "错误" } };
    const result = parseInsight(JSON.stringify(data), target, "phrase");
    expect(result.glosses).toEqual([{ tokenIds: [target.tokens[4].id], meaning: "干燥" },
      { tokenIds: target.tokens.slice(1, 3).map(t => t.id), meaning: "断层泥" }]);
    expect(parseInsight(JSON.stringify(data), target, "word").glosses).toEqual([]);
  });
  it.each(["word", "phrase"] as const)("keeps legacy compact ID lists conservative in %s mode", mode => {
    const target = sentence("There are many cells here.");
    const payload = { translation: "这里有许多细胞。", glosses: { "w0+w2": "错误", "w1+w2": "有许多", w4: "这里" } };
    const wire = { ...target, tokens: target.tokens.map((t, i) => ({ ...t, id: "w" + i })) };
    const result = parseInsight(JSON.stringify(payload), wire, mode);
    expect(result.glosses.map(g => g.meaning)).toEqual(mode === "word" ? ["这里"] : ["有许多", "这里"]);
    const incremental = new IncrementalTranslation(wire, mode);
    for (const char of JSON.stringify(payload)) incremental.append(char);
    expect(incremental.current).toEqual(result);
  });
  it.each([true, false])("sends only matched source text and leaves a dropped article unassigned, streaming %s", async streaming => {
    const target = sentence("The slip deficit changes the count."), progress = vi.fn();
    const reply = { translation: "滑动亏损改变了计数。", glosses: { changes: "改变", count: "计数", "slip deficit": "滑动亏损" } };
    const content = JSON.stringify(reply);
    const fetcher = vi.fn(async (_: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)), source = JSON.parse(body.messages[1].content);
      expect(init.body).not.toContain("private term");
      expect(source.translation).toBe(target.text);
      expect(source.glosses).toEqual({ The: "The", "slip deficit": "slip deficit", changes: "changes", the: "the", count: "count" });
      return streaming ? new Response([...content].map(frame).join("") + "data: [DONE]\n\n")
        : new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    });
    const result = await analyze(target, { ...config, preferredPhrases: ["slip deficit", "private term"] }, signal(), fetcher, 2, progress);
    const ids = target.tokens.map(t => t.id);
    expect(result.glosses).toEqual([
      { tokenIds: [ids[3]], meaning: "改变" }, { tokenIds: [ids[5]], meaning: "计数" },
      { tokenIds: [ids[1], ids[2]], meaning: "滑动亏损" }
    ]);
    expect(fetcher).toHaveBeenCalledOnce();
    if (streaming) {
      expect(progress.mock.calls[0][0].glosses).toEqual([]);
      expect(progress.mock.calls.at(-1)![0]).toEqual(result);
      expect(progress.mock.calls.every(([v]) => v.glosses.every((g: any, i: number) => g.meaning === result.glosses[i].meaning))).toBe(true);
    }
  });
  it("does not publish an untranslated request echo or cache it as a complete answer", async () => {
    const target = sentence("The new filter removes carbon dioxide."), progress = vi.fn();
    const fetcher = vi.fn(async (_: string, init: RequestInit) => {
      const source = JSON.parse(String(init.body)).messages[1].content;
      return new Response(frame(source) + "data: [DONE]\n\n");
    });
    await expect(analyze(target, config, signal(), fetcher, 1, progress)).rejects.toThrow(/原文/);
    expect(progress).not.toHaveBeenCalled();
  });
  it("separates phrase caches without changing the speech or single-word cache", () => {
    const profile = defaultConfig(), trans = profile.translationProfiles[0];
    const original = createProviders(profile); trans.preferredPhrases = ["fault gouge"];
    expect(createProviders(profile).insightScope).toBe(original.insightScope);
    trans.glossMode = "phrase"; const first = createProviders(profile);
    trans.preferredPhrases = ["slip deficit"]; const second = createProviders(profile);
    expect(first.insightScope).not.toBe(second.insightScope);
    expect(first.audioScope).toBe(second.audioScope);
  });
});
