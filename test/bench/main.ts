// SPDX-License-Identifier: AGPL-3.0-only
// Repeatable measurements for the costs that grow with document size or reply length.
// Run with `npm run bench`; every number comes from a Node simulation, not from Zotero or a live service.
import { buildDocument } from "../../src/document";
import { Engine, type AudioOutput } from "../../src/engine";
import { mappedSelection } from "../../src/selection-model";
import { analyze } from "../../src/translation";
import type { SpeechClip } from "../../src/types";
import { spawnSync } from "node:child_process";

const collect = () => (globalThis as { gc?: () => void }).gc?.();
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const paragraph = (sentences: number, words = 24) => Array.from({ length: sentences }, (_, i) =>
  `Sentence number ${i} ` + "alpha beta gamma delta ".repeat(words / 4).trim() + ".").join(" ");
const structure = (paragraphs: number, sentences = 8) => ({ content: Array.from({ length: paragraphs }, () => ({ content: [{ text: paragraph(sentences) }] })) });
const results: Record<string, number> = {};
const report = (name: string, value: number, unit: string, note = "") => {
  results[name] = Number(value.toFixed(2));
  console.log(`${name.padEnd(46)} ${value.toFixed(value < 10 ? 2 : 1).padStart(9)} ${unit}${note ? "  " + note : ""}`);
};
class Output implements AudioOutput {
  currentTime = 0; ended = () => {}; error = (_message: string) => {};
  load(_clip: SpeechClip) {} async play() {} pause() {} stop() {} setRate() {}
}

async function documentMemory(paragraphs: number) {
  const source = structure(paragraphs);
  buildDocument(structure(1), "warm");
  const settle = async () => { for (let i = 0; i < 3; i++) { collect(); await new Promise<void>(resolve => setImmediate(resolve)); } };
  await settle(); const before = process.memoryUsage();
  const model = buildDocument(source, "bench");
  await settle(); const after = process.memoryUsage();
  // Typed-array backing stores are outside the JS heap; include both. A fresh
  // worker prevents old timing samples being collected inside this measurement.
  const heap = after.heapUsed - before.heapUsed, buffers = after.arrayBuffers - before.arrayBuffers;
  if (heap < 0 || buffers < 0) throw new Error("Document memory measurement overlapped garbage collection");
  return { heap, buffers, retained: heap + buffers, sentences: model.sentences.length };
}

function documentModel() {
  for (const paragraphs of [60, 600]) {
    const source = structure(paragraphs), chars = source.content.reduce((n, block) => n + block.content[0].text.length, 0);
    const runs: number[] = [];
    for (let i = 0; i < 5; i++) { const started = performance.now(); buildDocument(source, "bench"); runs.push(performance.now() - started); }
    const measured = spawnSync(process.execPath, ["--expose-gc", process.argv[1], "--document-memory", String(paragraphs)], { encoding: "utf8" });
    if (measured.status !== 0) throw new Error(measured.stderr || "Document memory worker failed");
    const { heap, buffers, retained } = JSON.parse(measured.stdout);
    const model = buildDocument(source, "bench");
    const label = `document ${Math.round(chars / 1000)}k chars`;
    report(`${label}: build`, median(runs), "ms", `${model.sentences.length} sentences`);
    report(`${label}: retained`, retained / 1048576, "MiB", `${(retained / chars).toFixed(0)} B/char`);
    report(`${label}: heap retained`, heap / 1048576, "MiB");
    report(`${label}: array buffers`, buffers / 1048576, "MiB");
    const target = model.sentences.at(-3)!, first = target.units.at(0)!, last = target.units.at(20)!;
    const range = { start: [...first.ref, first.start], end: [...last.ref, last.end] }, text = target.text.slice(0, 21);
    const mapped: number[] = [];
    for (let i = 0; i < 15; i++) {
      const started = performance.now();
      if (!mappedSelection(model, [range], text)?.fragments.length) throw new Error("selection did not map");
      mapped.push(performance.now() - started);
    }
    report(`${label}: first selection (index setup)`, mapped[0], "ms");
    report(`${label}: map one selection`, median(mapped), "ms");
  }
}

async function streamedTranslation() {
  for (const words of [20, 40, 80]) {
    const sentence = buildDocument({ content: [{ content: [{ text: "Word ".repeat(words - 1).trim() + " end." }] }] }, "bench").sentences[0];
    const reply = JSON.stringify({ translation: "这是一个用于基准测试的目标句子的完整中文译文，长度与常见学术长句相当，并包含若干术语。",
      glosses: sentence.tokens.map((_, i) => ({ tokenIds: [`w${i}`], meaning: "语境含义" })) });
    const frames: string[] = [];
    for (let i = 0; i < reply.length; i += 4) frames.push(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(i, i + 4) } }] })}\n\n`);
    frames.push("data: [DONE]\n\n");
    const fetcher = async () => new Response(new ReadableStream({ start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame)); controller.close();
    } }), { headers: { "Content-Type": "text/event-stream" } });
    const config = { key: "bench", model: "bench", baseUrl: "https://example.test/v1" }, rounds = 20;
    let callbacks = 0;
    for (let i = 0; i < 5; i++) await analyze(sentence, config, new AbortController().signal, fetcher, 2);
    const started = performance.now();
    for (let i = 0; i < rounds; i++) await analyze(sentence, config, new AbortController().signal, fetcher, 2, () => { callbacks++; });
    report(`translation stream ${words} words: CPU`, (performance.now() - started) / rounds, "ms", `${frames.length - 1} deltas`);
    report(`translation stream ${words} words: callbacks`, callbacks / rounds, "per sentence");
  }
}

async function prefetchAfterOneClick() {
  for (const sentences of [4, 12, 40]) {
    const model = buildDocument({ content: [{ content: [{ text: paragraph(sentences, 12) }] }, { content: [{ text: paragraph(4, 12) }] }] }, "bench");
    let speech = 0, characters = 0, translations = 0;
    const engine = new Engine(new Output(), {
      speech: async sentence => { speech++; characters += sentence.text.length; return { audio: new Blob([new Uint8Array(1000)]), timings: [], duration: 4 }; },
      insight: async () => { translations++; return { translation: "译", glosses: [], contextTruncated: false }; }
    });
    await engine.start(model, 0); await new Promise(resolve => setTimeout(resolve, 50)); engine.stop();
    const label = `one click, ${sentences}-sentence paragraph`;
    report(`${label}: speech requests`, speech, "requests", `${characters} chars sent`);
    report(`${label}: translation requests`, translations, "requests");
  }
}

const memoryArgument = process.argv.indexOf("--document-memory");
if (memoryArgument >= 0) console.log(JSON.stringify(await documentMemory(Number(process.argv[memoryArgument + 1]))));
else {
  console.log(`Zotero EchoRead benchmarks (Node ${process.version}${(globalThis as { gc?: unknown }).gc ? "" : ", run with --expose-gc for memory figures"})\n`);
  documentModel(); await streamedTranslation(); await prefetchAfterOneClick();
  if (process.argv.includes("--json")) console.log("\n" + JSON.stringify(results));
}
