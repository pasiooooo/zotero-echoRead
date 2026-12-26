// SPDX-License-Identifier: AGPL-3.0-only
import type { SelectionKind } from "./selection-analysis";
import { hasOrderedSources, lineHyphen, sentenceRanges, wordTokens } from "./document";
import type { DocumentModel, SentenceRef } from "./types";
import { SourceUnits, SourceUnitsBuilder, type SourceNode } from "./source-units";

export interface SelectionFragment { sentence: SentenceRef; start: number; end: number }
export interface TextSelection { text: string; kind: SelectionKind; fragments: SelectionFragment[] }
export interface MappedSelectionRange { start: number[]; end: number[] }

export function normalizeSelectionText(text: string): string {
  return text.normalize("NFKC").replace(/[\u00ad\u200b]/gu, "")
    .replace(lineHyphen, "").replace(/\s+/gu, " ").trim();
}
const compact = (text: string) => normalizeSelectionText(text).replace(/\s/gu, "");
const withoutPunctuation = (text: string) => compact(text).replace(/[.!?。！？…"'’”）)\]]+$/gu, "");
/** Compare SDT paths with optional UTF-16 offsets, without allocating a path per unit. */
function compare(a: readonly number[], b: readonly number[], endA?: number, endB?: number) {
  for (let i = 0; i <= Math.max(a.length, b.length); i++) {
    const left = i < a.length ? a[i] : i === a.length ? endA ?? -1 : -1;
    const right = i < b.length ? b[i] : i === b.length ? endB ?? -1 : -1;
    if (left !== right) return left - right;
  }
  return 0;
}

const sourceBounds = new WeakMap<DocumentModel, { index: number; start: number[]; end: number[] }[]>();
/** Canonical models are immutable; compute coarse source bounds once, then inspect only candidates. */
export function sourceCandidateIndices(model: DocumentModel, ranges: MappedSelectionRange[]): number[] {
  if (!ranges.length) return [];
  if (hasOrderedSources(model)) {
    // Trimmed edges always have a source. Expansion can give adjacent units
    // equal offsets, hence lower-bound on end > start, not on start >= start.
    const { sentences } = model;
    const matches: number[] = [];
    for (const range of ranges) {
      let lo = 0, hi = sentences.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2), units = sentences[mid].units, last = units.length - 1;
        if (compare(units.sourceAt(last)!.ref, range.start, units.endAt(last)) <= 0) lo = mid + 1;
        else hi = mid;
      }
      for (; lo < sentences.length; lo++) {
        const { units } = sentences[lo];
        if (compare(units.sourceAt(0)!.ref, range.end, units.startAt(0)) >= 0) break;
        matches.push(lo);
      }
    }
    return ranges.length === 1 ? matches : [...new Set(matches)].sort((a, b) => a - b);
  }
  let bounds = sourceBounds.get(model);
  if (!bounds) {
    bounds = [];
    model.sentences.forEach((sentence, index) => {
      let first: SourceNode | undefined, last: SourceNode | undefined, firstStart = 0, lastEnd = 0;
      sentence.units.forEachSource((source, start, end) => {
        if (!first || (source === first ? start - firstStart : compare(source.ref, first.ref, start, firstStart)) < 0) {
          first = source; firstStart = start;
        }
        if (!last || (source === last ? end - lastEnd : compare(source.ref, last.ref, end, lastEnd)) > 0) {
          last = source; lastEnd = end;
        }
      });
      if (first && last) bounds!.push({ index, start: [...first.ref, firstStart], end: [...last.ref, lastEnd] });
    });
    sourceBounds.set(model, bounds);
  }
  const candidates: number[] = [];
  for (const bound of bounds) for (const range of ranges) {
    if (compare(bound.end, range.start) > 0 && compare(bound.start, range.end) < 0) { candidates.push(bound.index); break; }
  }
  return candidates;
}

let segmenter: Intl.Segmenter | undefined;
export const selectionWords = (text: string) => (segmenter ??= new Intl.Segmenter(undefined, { granularity: "word" })).segment(text);

export function selectionKind(text: string, fragments: SelectionFragment[]): SelectionKind {
  if (fragments.length > 1) return "paragraph";
  const fragment = fragments[0];
  if (fragment && withoutPunctuation(text) === withoutPunctuation(fragment.sentence.text)
    && fragment.sentence.tokens.length > 1) return "sentence";
  if (/^[a-z0-9]+(?: [a-z0-9]+){0,4}$/i.test(text)) return "word";
  if (sentenceRanges(text).length > 1) return "paragraph";
  let words = 0;
  for (const part of selectionWords(text)) if (part.isWordLike && ++words >= 6) return "sentence";
  return words > 1 && /[.!?。！？]["'’”）)\]]*$/u.test(text) ? "sentence" : "word";
}

/** Reconcile native PDF selection with canonical source offsets, never text-search the whole document. */
export function mappedSelection(model: DocumentModel, ranges: MappedSelectionRange[], nativeText: string): TextSelection | undefined {
  const text = normalizeSelectionText(nativeText);
  if (!text || !/[\p{L}\p{N}]/u.test(text)) return;
  const ordered = ranges.filter(range => Array.isArray(range.start) && Array.isArray(range.end)
    && [...range.start, ...range.end].every(Number.isInteger)).map(range =>
    compare(range.start, range.end) <= 0 ? range : { start: range.end, end: range.start });
  let fragments: SelectionFragment[] = [];
  for (const index of sourceCandidateIndices(model, ordered)) {
    const sentence = model.sentences[index], { units } = sentence;
    let start = -1, end = -1;
    const ref = ordered.length === 1 && units.linear && units.sourceAt(0)?.ref;
    if (ref && [ordered[0].start, ordered[0].end].every(path => path.length === ref.length + 1 && ref.every((v, i) => v === path[i]))) {
      start = Math.max(0, ordered[0].start.at(-1)! - units.startAt(0));
      end = Math.min(units.length, ordered[0].end.at(-1)! - units.startAt(0));
    } else units.forEachSource((source, sourceStart, sourceEnd, index) => {
      for (const range of ordered) {
        if (compare(source.ref, range.start, sourceEnd) > 0 && compare(source.ref, range.end, sourceStart) < 0) {
          if (start < 0) start = index;
          end = index + 1; break;
        }
      }
    });
    if (start >= 0) {
      while (start < end && /\s/u.test(sentence.text[start])) start++;
      while (end > start && /\s/u.test(sentence.text[end - 1])) end--;
      if (start < end) fragments.push({ sentence, start, end });
    }
  }
  const selectedText = () => fragments.map(f => f.sentence.text.slice(f.start, f.end)).join(" ");
  const needle = compact(text);
  let canonical = selectedText();
  if (compact(canonical) !== needle) {
    // Some native mappers return a whole block. Refine only within those mapped
    // sentences; ambiguous repeated excerpts must not borrow another occurrence.
    const candidates = fragments.map(f => f.sentence), joined = candidates.map(s => s.text).join("").replace(/\s/gu, "");
    const found = joined.indexOf(needle);
    fragments = [];
    if (found >= 0 && joined.indexOf(needle, found + 1) < 0) {
      let cursor = 0;
      for (const sentence of candidates) {
        let start = -1, end = 0;
        for (let i = 0; i < sentence.text.length && cursor < found + needle.length; i++) {
          if (/\s/u.test(sentence.text[i]) || cursor++ < found) continue;
          if (start < 0) start = i;
          end = i + 1;
        }
        if (start >= 0) fragments.push({ sentence, start, end });
        if (cursor === found + needle.length) break;
      }
    }
    canonical = selectedText() || text;
  }
  return { text: canonical, kind: selectionKind(canonical, fragments), fragments };
}

export function isComplete({ sentence, start, end }: SelectionFragment): boolean {
  return (start === 0 && end === sentence.text.length)
    || withoutPunctuation(sentence.text.slice(start, end)) === withoutPunctuation(sentence.text);
}

export function fragmentSentence(fragment: SelectionFragment): SentenceRef {
  const { sentence, start, end } = fragment;
  if (isComplete(fragment)) return sentence;
  const text = sentence.text.slice(start, end).trim();
  const id = `${sentence.id}:selection:${start}-${end}`;
  const tokens = wordTokens(id, text, selectionWords(text));
  return { ...sentence, id, text, tokens, selectionFragment: true, paragraphStart: sentence.paragraphStart + start, units: sentence.units.slice(start, end) };
}

/** Canonical PDF offsets establish both edges; punctuation alone cannot prove a full sentence. */
export function completeAnalysisSelection(selection: TextSelection): { text: string; sentences: string[]; skippedFragments: number; unavailable?: string } {
  if (!selection.fragments.length) return { text: "", sentences: [], skippedFragments: 0,
    unavailable: "无法确认完整句子的边界，已略过结构分析。" };
  const sentences = selection.fragments.filter(isComplete)
    .map(fragment => normalizeSelectionText(fragment.sentence.text.slice(fragment.start, fragment.end)));
  const skippedFragments = selection.fragments.length - sentences.length;
  return { text: sentences.join(" "), sentences, skippedFragments,
    ...(!sentences.length ? { unavailable: "选区中没有完整句子，已略过结构分析。" } : {}) };
}

/** A short phrase can have a word popup. Count the selected lexical units
 * instead, keeping hyphenated words and apostrophes together for recordings. */
export function hasMultipleWords({ text, tokens }: SentenceRef): boolean {
  return tokens.some((token, index) => index > 0 && !/^[-‐‑'’‘]$/u.test(text.slice(tokens[index - 1].end, token.start)));
}

/** A pronunciation target carries only selected words and their exact PDF source spans. */
export function selectionSpeechSentence(selection: TextSelection): SentenceRef {
  const target = normalizeSelectionText(selection.text);
  let text = ""; const units = new SourceUnitsBuilder(target.length);
  selection.fragments.forEach((fragment, index) => {
    if (index && text && !text.endsWith(" ")) { text += " "; units.append(); }
    for (let offset = fragment.start; offset < fragment.end; offset++) {
      const char = fragment.sentence.text[offset];
      if (/\s/u.test(char)) { if (!text || text.endsWith(" ")) continue; text += " "; units.append(); }
      else { text += char; units.appendFrom(fragment.sentence.units, offset); }
    }
  });
  if (text.endsWith(" ")) { text = text.slice(0, -1); units.pop(); }
  const id = "selection-pronunciation:" + JSON.stringify(selection.fragments.length
    ? selection.fragments.map(fragment => [fragment.sentence.id, fragment.start, fragment.end]) : [target]);
  const tokens = wordTokens(id, target, selectionWords(target));
  return { id, text: target, paragraphId: id, paragraphText: target, paragraphStart: 0, contextComplete: false, tokens,
    units: text === target && units.length === target.length ? units.finish() : SourceUnits.empty(target.length) };
}
