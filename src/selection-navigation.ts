// SPDX-License-Identifier: AGPL-3.0-only
import { glossUnits } from "./gloss-units";
import type { SelectionFragment } from "./selection-model";
import type { DocumentModel, Gloss, SentenceRef } from "./types";

export interface WordTarget extends SelectionFragment { ids: string[] }
type CachedGlosses = (sentence: SentenceRef) => Gloss[] | undefined;

// A navigation step is synchronous. Use the existing phrase recognizer and
// any completed glosses, never wait for a provider or infer a phrase length
// from the number of words that the user happened to highlight.
function targets(sentence: SentenceRef, phrases: boolean, preferred: string[] | undefined,
  cached?: CachedGlosses): WordTarget[] {
  const units = glossUnits(sentence, phrases, preferred, true);
  const result: WordTarget[] = [];
  const learned = new Map<string, string[]>();
  if (phrases) {
    for (const { tokenIds } of cached?.(sentence) ?? []) {
      if (tokenIds.length >= 2 && tokenIds.length <= 8) learned.set(tokenIds[0], tokenIds);
    }
  }
  for (let i = 0; i < units.length;) {
    const { token, ids } = units[i];
    const group = learned.get(ids[0]);
    // Cached groups can join adjacent singletons, never split a known term
    // or cross punctuation. Token IDs distinguish repeated words on a page.
    if (group && group.every((id, offset) => {
      const part = units[i + offset];
      return part?.ids.length === 1 && part.ids[0] === id && (!offset ||
        /^[\s‐‑-]+$/u.test(sentence.text.slice(units[i + offset - 1].token.end, part.token.start)));
    })) {
      result.push({ sentence, start: token.start, end: units[i + group.length - 1].token.end, ids: group });
      i += group.length;
    } else {
      result.push({ sentence, start: token.start, end: token.end, ids });
      i++;
    }
  }
  return result;
}

export class WordNavigation {
  private index: number;
  private phrases: boolean;
  readonly selectedPhrase: boolean;
  constructor(private model: DocumentModel, private current: SelectionFragment, phrases: boolean,
    private preferred?: string[], private cached?: CachedGlosses) {
    const { sentence, start, end } = current;
    this.index = model.sentences.indexOf(sentence);
    const part = sentence.text.slice(start, end);
    this.selectedPhrase = /\s/u.test(part) && part.length <= 96 &&
      targets(sentence, true, preferred, cached).some(t => t.ids.length > 1 && t.start === start && t.end === end);
    this.phrases = phrases || this.selectedPhrase;
  }

  step(direction: -1 | 1): WordTarget | undefined {
    if (this.index < 0) return;
    for (let index = this.index; index >= 0 && index < this.model.sentences.length; index += direction) {
      const sentence = this.model.sentences[index];
      const units = targets(sentence, this.phrases, this.preferred, this.cached);
      const match = direction === 1
        ? units.find(t => index !== this.index || t.start >= this.current.end)
        : units.reverse().find(t => index !== this.index || t.end <= this.current.start);
      if (match) {
        this.current = match; this.index = index;
        return match;
      }
    }
  }
}
