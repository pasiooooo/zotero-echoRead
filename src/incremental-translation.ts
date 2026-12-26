// SPDX-License-Identifier: AGPL-3.0-only
import { phraseIndex } from "./gloss-units";
import { parseModelJSON, ReasoningBoundary } from "./model-output";
import type { Gloss, GlossMode, SentenceInsight, SentenceRef } from "./types";

// Shared by streaming and final parsing. Each streamed gloss is checked exactly once.
export class GlossAccumulator {
  readonly glosses: Gloss[] = [];
  private readonly indices: Map<string, number>;
  private readonly used = new Set<string>();
  private bySource?: ReturnType<typeof phraseIndex>;
  constructor(private readonly sentence: SentenceRef, private readonly mode: GlossMode) {
    this.indices = new Map(sentence.tokens.map((token, index) => [token.id, index]));
  }
  private ids(value: unknown): unknown {
    if (typeof value !== "string") return value;
    if (this.mode === "phrase") {
      const literal = (this.bySource ??= phraseIndex(this.sentence))(value);
      if (literal) return literal;
    }
    if (this.indices.has(value)) return [value];
    // Split only explicit lists of wire IDs. Never infer a range, a source
    // occurrence, or the position of an entry from its response order.
    if (this.mode !== "phrase" || value.length > 128
      || !/^w\d+(?:(?:\s*[+,/–-]\s*|\s+)w\d+){1,7}$/u.test(value)) return;
    return value.match(/w\d+/gu);
  }
  add(entry: any): boolean {
    // Keyed maps, short wire tuples and legacy objects share all ID checks.
    if (Array.isArray(entry)) {
      if (entry.length === 2) entry = { tokenIds: this.ids(entry[0]), meaning: entry[1] };
      else if (this.mode === "phrase" && entry.length >= 3 && entry.length <= 9) {
        entry = { tokenIds: entry.slice(0, -1), meaning: entry.at(-1) };
      } else return false;
    } else if (entry && typeof entry === "object" && !("tokenIds" in entry)) {
      const keys = Object.keys(entry);
      if (keys.length && keys.every(k => this.ids(k) && typeof entry[k] === "string")) {
        // Reject ambiguous wrappers mixing known and unknown identifiers.
        let changed = false;
        for (const id of keys) if (this.add([id, entry[id]])) changed = true;
        return changed;
      } else if (keys.length === 2) {
        const keyed = keys.find(k => this.indices.has(k));
        const id = entry.id ?? entry.tokenId ?? entry.token_id ?? entry.token ?? entry.ids ?? entry.token_ids;
        if (id !== undefined && ["meaning", "gloss", "translation"].some(k => Object.hasOwn(entry, k))) {
          entry = { tokenIds: this.ids(id), meaning: entry.meaning ?? entry.gloss ?? entry.translation };
        } else if (keyed && Object.hasOwn(entry, "meaning")) {
          // A few gateways repeat the source under its wire ID. A mismatch
          // could bind a valid meaning to a different occurrence.
          const source = this.sentence.tokens[this.indices.get(keyed)!].text;
          if (entry[keyed] !== source && entry[keyed] !== entry.meaning) return false;
          entry = { tokenIds: [keyed], meaning: entry.meaning };
        } else if (typeof entry.id === "string" && typeof entry.text === "string" && this.indices.has(entry.id)) {
          const source = this.sentence.tokens[this.indices.get(entry.id)!].text;
          if (entry.text.trim().toLowerCase() === source.trim().toLowerCase()) return false;
          entry = { tokenIds: [entry.id], meaning: entry.text };
        } else return false;
      } else return false;
    }
    if (!entry || !Array.isArray(entry.tokenIds) || !entry.tokenIds.length || typeof entry.meaning !== "string"
      || !entry.meaning.trim() || entry.meaning.length > 240) return false;
    const ids: unknown[] = entry.tokenIds;
    if (this.mode === "word" && ids.length !== 1 || ids.length > 8 || ids.length > 1 && ids.length === this.indices.size) return false;
    if (ids.some((id, index) => typeof id !== "string" || !this.indices.has(id) || this.used.has(id)
      || index > 0 && this.indices.get(id)! !== this.indices.get(ids[index - 1] as string)! + 1)) return false;
    for (let i = 1; i < ids.length; i++) {
      const right = this.indices.get(ids[i] as string)!, tokens = this.sentence.tokens;
      if (/[,;:！？，；。：!?]/u.test(this.sentence.text.slice(tokens[right - 1].end, tokens[right].start))) return false;
    }
    for (const id of ids as string[]) this.used.add(id);
    this.glosses.push({ tokenIds: [...ids] as string[], meaning: entry.meaning.trim() });
    return true;
  }
}

type Frame = {
  kind: "object" | "array";
  role: "root" | "glosses" | "map" | "gloss" | "other";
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
  private stringKind: "key" | "translation" | "meaning" | "skip" = "skip";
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
          else if (this.stringKind === "meaning") {
            this.work.parsedGlosses++;
            if (this.accumulator.add([frame.key, value]) && this.rootHasTranslation) this.revision++;
            frame.phase = "comma";
          } else {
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
      this.stringKind = (frame.role === "root" || frame.role === "map") && frame.phase === "key" ? "key"
        : frame.role === "map" && frame.phase === "value" ? "meaning"
        : frame.role === "root" && frame.phase === "value" && frame.key === "translation" ? "translation" : "skip";
      this.string = this.stringKind === "skip" ? "" : '"';
      return;
    }
    if (c === ":") { frame.phase = "value"; return; }
    if (c === ",") { this.primitive = false; frame.phase = frame.kind === "object" ? "key" : "value"; frame.key = undefined; return; }
    if (c === "{" || c === "[") {
      const role = frame.role === "root" && frame.key === "glosses" ? (c === "[" ? "glosses" : "map")
        : frame.role === "glosses" ? "gloss" : "other";
      frame.phase = "comma";
      this.stack.push({ kind: c === "{" ? "object" : "array", role, phase: c === "{" ? "key" : "value" });
      if (role === "gloss") this.capture = { depth: this.stack.length, text: c };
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
