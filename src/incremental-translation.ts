// SPDX-License-Identifier: AGPL-3.0-only
import { parseModelJSON, ReasoningBoundary } from "./model-output";
import type { Gloss, GlossMode, SentenceInsight, SentenceRef } from "./types";

// Shared by streaming and final parsing. Each streamed gloss is checked exactly once.
export class GlossAccumulator {
  readonly glosses: Gloss[] = [];
  private readonly indices: Map<string, number>;
  private readonly used = new Set<string>();
  constructor(sentence: SentenceRef, private readonly mode: GlossMode) {
    this.indices = new Map(sentence.tokens.map((token, index) => [token.id, index]));
  }
  add(entry: any): boolean {
    if (!entry || !Array.isArray(entry.tokenIds) || !entry.tokenIds.length || typeof entry.meaning !== "string"
      || !entry.meaning.trim() || entry.meaning.length > 240) return false;
    const ids: unknown[] = entry.tokenIds;
    if (this.mode === "word" && ids.length !== 1 || ids.length > 1 && ids.length === this.indices.size) return false;
    if (ids.some((id, index) => typeof id !== "string" || !this.indices.has(id) || this.used.has(id)
      || index > 0 && this.indices.get(id)! !== this.indices.get(ids[index - 1] as string)! + 1)) return false;
    for (const id of ids as string[]) this.used.add(id);
    this.glosses.push({ tokenIds: [...ids] as string[], meaning: entry.meaning.trim() });
    return true;
  }
}

type Frame = {
  kind: "object" | "array";
  role: "root" | "glosses" | "gloss" | "other";
  phase: "key" | "colon" | "value" | "comma";
  key?: string;
};

/** A forward-only JSON scanner: incomplete strings and gloss objects stay private.
 * It ignores wrappers, tracks escapes across chunks, and parses only completed
 * translation strings and individual direct gloss entries. Final JSON validation
 * remains the caller's responsibility; no missing delimiters are invented here.
 */
export class IncrementalTranslation {
  private stack: Frame[] = [];
  private quoted = false;
  private escaped = false;
  private stringKind: "key" | "translation" | "skip" = "skip";
  private string = "";
  private primitive = false;
  private capture: { depth: number; text: string } | undefined;
  private boundary = new ReasoningBoundary();
  private rootHasTranslation = false;
  private candidate: { translation: string; accumulator: GlossAccumulator } | undefined;
  private translationCount = 0;
  private revision = 0;
  private accumulator: GlossAccumulator;
  // Deterministic work counters support a complexity guard without timing noise.
  readonly work = { scannedCharacters: 0, parsedStrings: 0, parsedGlosses: 0 };
  constructor(private readonly sentence: SentenceRef, private readonly mode: GlossMode) {
    this.accumulator = new GlossAccumulator(sentence, mode);
  }
  get ambiguous(): boolean { return this.translationCount > 1; }
  get current(): SentenceInsight | undefined {
    return this.candidate && !this.ambiguous ? { translation: this.candidate.translation,
      glosses: [...this.candidate.accumulator.glosses], contextTruncated: !this.sentence.contextComplete } : undefined;
  }
  replace(content: string): SentenceInsight | undefined {
    this.stack = []; this.quoted = false; this.escaped = false; this.stringKind = "skip"; this.string = "";
    this.primitive = false; this.capture = undefined; this.boundary = new ReasoningBoundary();
    this.rootHasTranslation = false; this.candidate = undefined; this.translationCount = 0; this.revision = 0;
    this.accumulator = new GlossAccumulator(this.sentence, this.mode);
    return this.append(content);
  }
  append(delta: string): SentenceInsight | undefined {
    const before = this.revision;
    for (let index = 0; index < delta.length; index++) { this.work.scannedCharacters++; this.character(delta[index]); }
    return this.revision !== before ? this.current : undefined;
  }
  private character(c: string): void {
    if (!this.stack.length) {
      if (this.boundary.visible(c) && c === "{") {
        // A new root has its own IDs, glosses and translation. Retain the last
        // unique candidate separately while unrelated/invalid roots are scanned.
        this.accumulator = new GlossAccumulator(this.sentence, this.mode);
        this.rootHasTranslation = false;
        this.stack.push({ kind: "object", role: "root", phase: "key" });
      }
      return;
    }
    if (this.capture) this.capture.text += c;
    const frame = this.stack.at(-1)!;
    if (this.quoted) {
      if (this.stringKind !== "skip") this.string += c;
      if (this.escaped) this.escaped = false;
      else if (c === "\\") this.escaped = true;
      else if (c === '"') {
        this.quoted = false;
        if (this.stringKind !== "skip") {
          let value: unknown;
          this.work.parsedStrings++;
          try { value = JSON.parse(this.string); } catch { value = undefined; }
          if (this.stringKind === "key") { frame.key = typeof value === "string" ? value : undefined; frame.phase = "colon"; }
          else {
            if (typeof value === "string" && value.trim() && value.length <= 20_000) {
              if (!this.rootHasTranslation) { this.rootHasTranslation = true; this.translationCount++; }
              this.candidate = { translation: value.trim(), accumulator: this.accumulator };
              this.revision++;
            }
            frame.phase = "comma";
          }
        } else frame.phase = frame.phase === "key" ? "colon" : "comma";
        this.string = "";
      }
      return;
    }
    if (/\s/u.test(c)) { if (this.primitive) { this.primitive = false; frame.phase = "comma"; } return; }
    if (c === '"') {
      this.quoted = true; this.escaped = false;
      this.stringKind = frame.role === "root" && frame.phase === "key" ? "key"
        : frame.role === "root" && frame.phase === "value" && frame.key === "translation" ? "translation" : "skip";
      this.string = this.stringKind === "skip" ? "" : '"';
      return;
    }
    if (c === ":") { frame.phase = "value"; return; }
    if (c === ",") { this.primitive = false; frame.phase = frame.kind === "object" ? "key" : "value"; frame.key = undefined; return; }
    if (c === "{" || c === "[") {
      const role = frame.role === "root" && frame.key === "glosses" && c === "[" ? "glosses"
        : frame.role === "glosses" && c === "{" ? "gloss" : "other";
      frame.phase = "comma";
      this.stack.push({ kind: c === "{" ? "object" : "array", role, phase: c === "{" ? "key" : "value" });
      if (role === "gloss") this.capture = { depth: this.stack.length, text: "{" };
      return;
    }
    if (c === "}" || c === "]") {
      if (this.capture?.depth === this.stack.length) {
        const candidate = this.capture.text; this.capture = undefined; this.work.parsedGlosses++;
        try {
          if (this.accumulator.add(parseModelJSON(candidate)) && this.rootHasTranslation) this.revision++;
        } catch { /* Ignore malformed entries. */ }
      }
      this.stack.pop(); this.primitive = false;
      return;
    }
    this.primitive = true;
  }
}
