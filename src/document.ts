// SPDX-License-Identifier: AGPL-3.0-only
import type { DocumentModel, SdtNode, SentenceRef, SourceSpan, Structure } from "./types";
import { SourceUnitsBuilder, SourceUnits, type SourceNode } from "./source-units";

interface Part { node: SdtNode; ref: number[] }
const key = (ref: number[]) => ref.join(".");

function leafParts(structure: Structure): Part[] {
  const result: Part[] = [];
  function visit(nodes: SdtNode[], prefix: number[]) {
    nodes.forEach((node, i) => {
      if (node.flowClass === "excluded") return;
      const ref = [...prefix, i];
      if (node.content?.some(n => typeof n.text === "string")) result.push({ node, ref });
      else if (node.content) visit(node.content, ref);
    });
  }
  visit(structure.content, []);
  return result;
}

// The first newline is sufficient. Scanning the same whitespace tail for every possible
// split of a newline run made malformed PDF line wraps disproportionately expensive.
export const lineHyphen = /(?<=\p{L})-[^\S\r\n]*[\r\n]\s*(?=\p{Ll})/gu;
const special = new RegExp(lineHyphen.source + String.raw`|[^\x20-\x7e]| {2,}`, "gu");

function normalizeChain(parts: Part[]): { text: string; units: SourceUnits } {
  let text = "";
  const capacity = parts.reduce((sum, part) => sum + part.node.content!.reduce((n, node) => n + (node.text?.length || 0), 0), 0);
  const units = new SourceUnitsBuilder(Math.min(capacity, 16_384));
  function append(char: string, sourceId = 0, start = 0, end = 0) {
    if (/\s/u.test(char)) {
      if (!text || text.endsWith(" ")) return;
      char = " ";
    }
    text += char; units.append(sourceId, start, end);
  }
  parts.forEach(({ node: block, ref }, partIndex) => {
    const nodes = block.content || [];
    if (partIndex && text) {
      const first = nodes.find(n => n.text?.trim())?.text?.trimStart() || "";
      if (text.endsWith("-") && /^[a-z]/.test(first)) { text = text.slice(0, -1); units.pop(); }
      else if (/[\p{L}\p{N}]$/u.test(text.at(-1)!) && /^[\p{L}\p{N}]/u.test(first)) append(" ");
    }
    nodes.forEach((node, ni) => {
      const raw = node.text;
      if (typeof raw !== "string") return;
      const id = units.addSource(node, [...ref, ni]);
      let from = 0;
      // Copy printable ASCII runs once. Only exceptional glyphs need ICU normalization.
      const copy = (end: number) => {
        if (from < end && raw[from] === " " && (!text || text.endsWith(" "))) from++;
        text += raw.slice(from, end);
        for (; from < end; from++) units.append(id, from, from + 1);
      };
      for (const match of raw.matchAll(special)) {
        const char = match[0], start = match.index!;
        copy(start); from = start + char.length;
        if (char[0] === "-" || char === "\u00ad" || char === "\u200b") continue;
        if (char[0] === " ") { append(" ", id, start, start + 1); continue; }
        const expanded = char.normalize("NFKC");
        for (let i = 0; i < expanded.length; i++) append(expanded[i], id, start, from);
      }
      copy(raw.length);
    });
  });
  if (text.endsWith(" ")) { text = text.slice(0, -1); units.pop(); }
  return { text, units: units.finish() };
}

// Academic reference words have several abbreviated/plural forms; the following label supplies
// the evidence that their period is internal. Arbitrary short words are still sentence endings.
const LABEL_WORDS = "figs?|eqs?|tabs?|refs?|secs?|sects?|chaps?|apps?|suppl|supp|nos?|vols?|pp?";
const LABEL_ABBREVIATIONS = new RegExp(`\\b(?:${LABEL_WORDS}|al|vs|cf|ca|approx|e\\.g|i\\.e)\\.$`, "i");
const LABEL_AT_START = new RegExp(`^(?:${LABEL_WORDS})\\.(?=\\s|$)`, "i");
const LABEL_INITIAL_END = new RegExp(`\\b(?:${LABEL_WORDS})\\.\\s+[A-Z]\\.$`, "i");
const AUTHOR_NAME = "(?:\\p{Lu}\\.\\s*)*\\p{Lu}[\\p{Ll}\\p{M}]+(?:[-'’][\\p{L}\\p{M}]+)*(?:\\s+\\p{Lu}[\\p{Ll}\\p{M}]+)?";
const AUTHOR_SUBJECT = new RegExp(`^${AUTHOR_NAME}(?:\\s*(?:,|and|&)\\s+${AUTHOR_NAME})*\\s+et\\s+al\\.$`, "u");
// A lowercase word, number, single-letter label, alphanumeric label or Roman numeral.
const CONTINUATION = /^(?:[a-z0-9(\[]|[A-Z](?=[.\s,;:)\]]|$)|[A-Z]{1,3}\d|[IVXLCDM]+(?=[.\s,;:)\]]|$))/;
const SENTENCE_STARTERS = new Set(["a", "an", "the", "this", "that", "these", "those", "it", "its", "he", "she", "we", "they",
  "their", "our", "his", "her", "you", "your", "however", "therefore", "thus", "hence", "moreover", "furthermore", "meanwhile", "next",
  "then", "first", "second", "finally", "although", "because", "after", "before", "during", "in", "on", "at", "for", "with", "by", "to", "from"]);
let sentenceSegmenter: Intl.Segmenter | undefined;

function initialContinuation(prefix: string, next: string): boolean {
  // A reference label is not a person's initial, even if the next sentence starts with a capital.
  if (LABEL_INITIAL_END.test(prefix)) return false;
  const word = next.match(/^[\p{L}\p{M}]+/u)?.[0];
  const name = !!word && !SENTENCE_STARTERS.has(word.toLowerCase())
    && /^\p{Lu}[\p{Ll}\p{M}]+(?:[-'’][\p{Lu}\p{Ll}\p{M}]+)*(?=$|[\s.,;:!?()[\]])/u.test(next);
  const initials = prefix.match(/(?:^|[\s(\[])(\p{Lu}\.(?:\s+\p{Lu}\.)*)$/u);
  if (initials) {
    const before = prefix.slice(0, initials.index! + initials[0].length - initials[1].length).trimEnd();
    // Positive name-position evidence prevents "vitamin C. Results..." and "component B. Differences...".
    const namePosition = !before || /\s/u.test(initials[1])
      || /\b(?:by|with|and|from|to|of|for|named)\s*$/i.test(before) || /\b(?:Dr|Mr|Mrs|Ms|Prof)\.$/.test(before);
    return namePosition && (name || /^\p{Lu}\.(?=\s|$)/u.test(next));
  }
  const acronym = prefix.match(/(?:^|[^\p{L}\p{N}])((?:\p{Lu}\.){2,})$/u);
  if (!acronym || !name) return false;
  const before = prefix.slice(0, acronym.index! + acronym[0].length - acronym[1].length).trimEnd();
  // Compact initials need an established name on either side; otherwise only a multiword proper
  // name provides evidence for an acronym continuation such as "U.S. Geological Survey".
  const nameContext = /\p{Lu}\.\s+\p{Lu}[\p{Ll}\p{M}]+\s+(?:and|with)$/u.test(before)
    || /^\p{Lu}[\p{Ll}\p{M}]+\s+(?:and|with)\s+\p{Lu}\.(?=\s|$)/u.test(next);
  const properName = /^\p{Lu}[\p{Ll}\p{M}]+\s+\p{Lu}[\p{Ll}\p{M}]+(?=$|[\s.,;:!?()[\]])/u.test(next);
  return nameContext || properName;
}
const unclosed = (text: string) => (text.match(/[(\[]/g)?.length || 0) - (text.match(/[)\]]/g)?.length || 0);
/** True when the brackets left open before `from` close within a short parenthetical span. */
function closesSoon(text: string, from: number, open: number, limit = 240): boolean {
  for (let index = from, depth = open; index < Math.min(text.length, from + limit); index++) {
    if (text[index] === "(" || text[index] === "[") depth++;
    else if ((text[index] === ")" || text[index] === "]") && --depth === 0) return true;
  }
  return false;
}

/** Splits sentences while keeping academic abbreviations and open parenthetical references together. */
export function sentenceRanges(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  // A lowercase/digit tail and a capitalized next word exclude initials,
  // titles and reference labels. Keep the academic author exception below.
  if (/^[A-Z][a-z]+(?: [a-z0-9]+)+[.!?](?: [A-Z][a-z]+(?: [a-z0-9]+)+[.!?])*$/.test(text) && !text.includes(" al.")) {
    let start = 0;
    for (const match of text.matchAll(/[.!?]/g)) { ranges.push({ start, end: match.index! + 1 }); start = match.index! + 2; }
    return ranges;
  }
  const pieces = (sentenceSegmenter ||= new Intl.Segmenter("en", { granularity: "sentence" })).segment(text);
  for (const piece of pieces) {
    const start = piece.index + (piece.segment.match(/^\s*/)?.[0].length || 0);
    const end = piece.index + piece.segment.trimEnd().length;
    const previous = ranges.at(-1);
    if (!previous || text[previous.end - 1] !== ".") {
      if (end > start) ranges.push({ start, end });
      continue;
    }
    const prefix = text.slice(previous.start, previous.end);
    const next = text.slice(start, end);
    const abbreviation = LABEL_ABBREVIATIONS.test(prefix) && CONTINUATION.test(next);
    const labelChain = /\b(?:suppl|supp)\.$/i.test(prefix) && LABEL_AT_START.test(next);
    const initials = /\p{Lu}\.$/u.test(prefix) && initialContinuation(prefix, next);
    // Only a standalone author subject can continue with a capitalized predicate. A citation
    // object in "the dataset was compiled by Kim et al." does not own the following sentence.
    const authorPredicate = prefix.endsWith("al.") && AUTHOR_SUBJECT.test(prefix) && /^[A-Z][a-z]+ed\b/.test(next)
      && !/^(?:Indeed|Based|Compared)\b/.test(next);
    const title = /\b(?:Dr|Mr|Mrs|Ms|Prof|St)\.$/.test(prefix);
    // A period inside an unfinished "(...)" whose closing bracket follows is never a sentence end.
    const depth = /[(\[]/.test(prefix) ? unclosed(prefix) : 0;
    if (abbreviation || labelChain || initials || authorPredicate || title || depth > 0 && closesSoon(text, start, depth)) previous.end = end;
    else if (end > start) ranges.push({ start, end });
  }
  return ranges;
}

/** Longest text handed to speech and translation as one sentence: roughly a minute of audio. */
export const MAX_SENTENCE_TOKENS = 160;
export const MAX_SENTENCE_CHARS = 1200;
type Range = { start: number; end: number };
type Word = { segment: string; index: number; isWordLike?: boolean };
let wordSegmenter: Intl.Segmenter | undefined;
const words = (text: string): Word[] => [...(wordSegmenter ||= new Intl.Segmenter("en", { granularity: "word" })).segment(text)];

/**
 * Tables, reference lists and other blocks without sentence punctuation would otherwise become one
 * sentence of thousands of words. Cut such a range after the best clause boundary so every piece
 * stays within what a speech service accepts.
 */
function speakableRanges(text: string, range: Range, segments: Word[]): Range[] {
  const slice = text.slice(range.start, range.end), pieces: Range[] = [];
  const tokens = segments.filter(segment => segment.isWordLike);
  let from = 0, tokenFrom = 0, segmentFrom = 0;
  while (from < slice.length) {
    while (tokenFrom < tokens.length && tokens[tokenFrom].index + tokens[tokenFrom].segment.length <= from) tokenFrom++;
    let limit = Math.min(slice.length, from + MAX_SENTENCE_CHARS, tokens[tokenFrom + MAX_SENTENCE_TOKENS]?.index ?? slice.length);
    // A hard character limit also covers symbols and punctuation, without bisecting a surrogate pair.
    if (/[\udc00-\udfff]/.test(slice[limit] || "")) limit--;
    let cut = limit;
    if (limit < slice.length) {
      while (segmentFrom < segments.length && segments[segmentFrom].index + segments[segmentFrom].segment.length <= from) segmentFrom++;
      let count = 0, best: { at: number; score: number } | undefined;
      for (let index = segmentFrom; index < segments.length; index++) {
        const segment = segments[index], end = segment.index + segment.segment.length;
        if (end > limit) break;
        if (segment.isWordLike) { count++; continue; }
        const rank = /[;；:：]/u.test(segment.segment) ? 3 : /[,，、]/u.test(segment.segment) ? 2 : /\s/u.test(segment.segment) ? 1 : 0;
        const score = (count >= MAX_SENTENCE_TOKENS / 2 || end - from >= MAX_SENTENCE_CHARS / 2 ? 10 : 0) + rank;
        if (rank && end > from && (!best || score >= best.score)) best = { at: end, score };
      }
      cut = best?.at ?? limit;
    }
    const piece = slice.slice(from, cut);
    const start = cut - piece.trimStart().length, end = from + piece.trimEnd().length;
    if (end > start) pieces.push({ start: range.start + start, end: range.start + end });
    from = cut;
  }
  return pieces;
}

// Only mark models whose linked parts were emitted in original SDT order.
const orderedModels = new WeakSet<DocumentModel>();
export const hasOrderedSources = (model: DocumentModel) => orderedModels.has(model);

// ASCII letters and digits separated only by spaces have unambiguous ICU
// boundaries. Leave abbreviations, contractions and all other scripts to ICU.
const simple = /^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*[.!?]?$/;
export function wordTokens(id: string, text: string, segments?: Iterable<Word>) {
  const tokens: SentenceRef["tokens"] = [], prefix = id + ":w";
  if (!segments && simple.test(text)) {
    const limit = text.length - Number(/[.!?]$/.test(text));
    for (let start = 0, end; start < limit; start = end + 1) {
      end = text.indexOf(" ", start);
      if (end === -1) end = limit;
      tokens.push({ id: prefix + tokens.length, text: text.slice(start, end), start, end });
    }
  } else for (const t of segments ?? words(text)) if (t.isWordLike) {
    tokens.push({ id: prefix + tokens.length, text: t.segment, start: t.index, end: t.index + t.segment.length });
  }
  return tokens;
}

// Keep tokens enumerable for callers that copy sentence records.
const lazyTokens = {
  enumerable: true, configurable: true,
  get(this: SentenceRef) {
    const value = wordTokens(this.id, this.text);
    if (!Object.isSealed(this)) Object.defineProperty(this, "tokens", { value, writable: true });
    return value;
  }
};

function sentencePlan(text: string) {
  const plan: (Range & { text: string; suffix: string; segments?: Word[] })[] = [];
  const add = ({ start, end }: Range, segments?: Word[]) => {
    plan.push({ start, end, text: text.slice(start, end), suffix: ":" + start + "-" + end, segments });
  };
  for (const range of sentenceRanges(text)) {
    const body = text.slice(range.start, range.end);
    if (body.length <= MAX_SENTENCE_TOKENS && /[a-z0-9]/i.test(body)) {
      add(range);
      continue;
    }
    const segments = words(body), count = segments.filter(t => t.isWordLike).length;
    if (!count) continue;
    if (count <= MAX_SENTENCE_TOKENS && body.length <= MAX_SENTENCE_CHARS) add(range, segments);
    else for (const part of speakableRanges(text, range, segments)) add(part);
  }
  return plan;
}

export function buildDocument(structure: Structure, documentId: string): DocumentModel {
  const parts = leafParts(structure);
  const byRef = new Map(parts.filter(p => p.node.nextPart || p.node.previousPart).map(p => [key(p.ref), p]));
  const emitted = new Set<Part>();
  let ordered = true;
  const sentences: SentenceRef[] = [];
  let lastPlain: string | undefined, lastText: string | undefined, plan: ReturnType<typeof sentencePlan> = [];
  for (const part of parts) {
    if (emitted.has(part)) continue;
    let root = part;
    let complete = true;
    const visited = root.node.previousPart && new Set([root]);
    while (root.node.previousPart) {
      const previous = byRef.get(key(root.node.previousPart));
      if (!previous || key(previous.node.nextPart || []) !== key(root.ref) || visited!.has(previous)) { complete = false; break; }
      visited!.add(previous); root = previous;
    }
    const chain: Part[] = [];
    let current: Part | undefined = root;
    while (current) {
      if (emitted.has(current)) { complete = false; break; }
      ordered &&= current === parts[emitted.size];
      emitted.add(current); chain.push(current);
      if (!current.node.nextPart) break;
      const next = byRef.get(key(current.node.nextPart));
      if (!next || key(next.node.previousPart || []) !== key(current.ref)) { complete = false; break; }
      current = next;
    }
    const content = root.node.content!, raw = chain.length === 1 && content.length === 1 ? content[0].text : undefined;
    const trimmed = raw?.trim();
    const paragraph = raw && trimmed && (trimmed === lastPlain || !/  |[^\S ]|[\u00ad\u200b\ud800-\udfff]/.test(trimmed) && trimmed.normalize("NFKC") === trimmed)
      ? { text: lastPlain = trimmed, units: SourceUnits.plain(content[0], [...root.ref, 0], raw.length, raw.length - raw.trimStart().length) }
      : normalizeChain(chain);
    const paragraphId = `${documentId}:p${key(root.ref)}`;
    if (paragraph.text && !/[.!?]["')\]]?$/.test(paragraph.text)) complete = false;
    if (paragraph.text !== lastText) plan = sentencePlan(lastText = paragraph.text);
    for (const { start, end, text, suffix, segments } of plan) {
      const id = paragraphId + suffix;
      const sentence = { id, text, paragraphId, paragraphText: paragraph.text, paragraphStart: start,
        contextComplete: complete, units: paragraph.units.slice(start, end) } as SentenceRef;
      if (segments) sentence.tokens = wordTokens(id, text, segments);
      else Object.defineProperty(sentence, "tokens", lazyTokens);
      sentences.push(sentence);
    }
  }
  const model = { sentences };
  if (ordered) orderedModels.add(model);
  return model;
}

export function sourceSpans(sentence: SentenceRef, tokenIds?: string[]): SourceSpan[] {
  const tokens = tokenIds ? sentence.tokens.filter(t => tokenIds.includes(t.id)) : undefined;
  const ranges = tokens ? tokens.map(t => [t.start, t.end]) : [[0, sentence.text.length]];
  const spans: SourceSpan[] = [];
  let previousSource: SourceNode | undefined;
  const append = (source: SourceNode, start: number, end: number) => {
    const previous = spans.at(-1);
    if (previous && (previousSource === source || previous.ref.length === source.ref.length
      && previous.ref.every((part, index) => part === source.ref[index])) && start <= previous.end) previous.end = Math.max(previous.end, end);
    else { spans.push({ node: source.node, ref: [...source.ref], start, end }); previousSource = source; }
  };
  const { units } = sentence;
  for (const [start, end] of ranges) {
    if (units.linear && start < end) append(units.sourceAt(start)!, units.startAt(start), units.endAt(end - 1));
    else units.forEachSource(append, start, end);
  }
  return spans;
}
