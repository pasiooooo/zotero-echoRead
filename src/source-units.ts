// SPDX-License-Identifier: AGPL-3.0-only
import type { SdtNode, SourceSpan } from "./types";

/** A text node and its immutable SDT path, shared by every normalized UTF-16 unit. */
export interface SourceNode { readonly node: SdtNode; readonly ref: readonly number[] }
const origin = (node: SdtNode, ref: readonly number[]) => Object.freeze({ node, ref: Object.freeze([...ref]) });
type SourceVisitor = (source: SourceNode, start: number, end: number, index: number) => void;

/**
 * Three uint32 values per normalized UTF-16 unit: source index + 1, original start,
 * original end. Zero source index means no source (including inserted separators).
 * Sentence/selection slices share the paragraph buffer. No per-character objects
 * are retained; only at() materializes a detached public span.
 */
export class SourceUnits {
  constructor(private readonly sources: readonly SourceNode[], private readonly data: Uint32Array,
    private readonly base = 0, readonly length = data.length / 3, readonly linear = false) {}
  // An unchanged BMP text node always uses the same (1,i,i+1) table.
  // Share numerical offsets only. Each paragraph owns its PDF node and path.
  private static identity = new Uint32Array(0);
  static plain(node: SdtNode, ref: number[], length: number, start = 0): SourceUnits {
    let offsets = SourceUnits.identity;
    if (offsets.length < length * 3) {
      offsets = new Uint32Array(Math.max(2048, length, offsets.length * 2 / 3) * 3);
      for (let i = 0, j = 0; j < offsets.length; i++) {
        offsets[j++] = 1; offsets[j++] = i; offsets[j++] = i + 1;
      }
      if (offsets.length <= 16384 * 3) SourceUnits.identity = offsets;
    }
    return new SourceUnits([origin(node, ref)], offsets, start * 3, length - start, true);
  }
  get byteLength(): number { return this.length * 12; }
  get sourceCount(): number { return this.sources.length; }
  static empty(length: number): SourceUnits { return new SourceUnits([], new Uint32Array(length * 3)); }
  private slot(index: number): number {
    // Keep all three reads outside the backing store for an out-of-view index.
    return Number.isInteger(index) && index >= 0 && index < this.length ? this.base + index * 3 : -3;
  }
  sourceAt(index: number): SourceNode | undefined { return this.sources[this.data[this.slot(index)] - 1]; }
  startAt(index: number): number { return this.data[this.slot(index) + 1]; }
  endAt(index: number): number { return this.data[this.slot(index) + 2]; }
  at(index: number): SourceSpan | null {
    index = Math.trunc(index);
    if (index < 0) index += this.length;
    const source = this.sourceAt(index);
    return source ? { node: source.node, ref: [...source.ref], start: this.startAt(index), end: this.endAt(index) } : null;
  }
  slice(start = 0, end = this.length): SourceUnits {
    const clamp = (i: number) => i < 0 ? Math.max(0, this.length + i) : Math.min(i, this.length);
    start = clamp(Math.trunc(start) || 0); end = Math.max(start, clamp(Math.trunc(end) || 0));
    return new SourceUnits(this.sources, this.data, this.base + start * 3, end - start, this.linear);
  }
  firstSource(): SourceNode | undefined {
    for (let index = this.base; index < this.base + this.length * 3; index += 3) if (this.data[index]) return this.sources[this.data[index] - 1];
  }
  get hasSources(): boolean { return !!this.firstSource(); }
  forEachSource(visit: SourceVisitor, start = 0, end = this.length): void {
    end = Math.min(Math.trunc(end), this.length);
    for (let index = Math.max(0, Math.trunc(start)); index < end; index++) {
      const offset = this.base + index * 3, id = this.data[offset];
      if (id) visit(this.sources[id - 1], this.data[offset + 1], this.data[offset + 2], index);
    }
  }
  someSource(predicate: (source: SourceNode, start: number, end: number) => boolean): boolean {
    for (let offset = this.base; offset < this.base + this.length * 3; offset += 3) {
      const id = this.data[offset];
      if (id && predicate(this.sources[id - 1], this.data[offset + 1], this.data[offset + 2])) return true;
    }
    return false;
  }
}

/** Mutable construction stays local; finish seals the source table and trims capacity once. */
export class SourceUnitsBuilder {
  private sources: SourceNode[] = [];
  private sourceIds = new Map<SourceNode, number>();
  private data: Uint32Array;
  length = 0;
  constructor(capacity = 64) { this.data = new Uint32Array(Math.max(1, Math.trunc(capacity)) * 3); }
  addSource(node: SdtNode, ref: readonly number[]): number {
    return this.register(origin(node, ref));
  }
  private register(source: SourceNode): number {
    const known = this.sourceIds.get(source);
    if (known !== undefined) return known;
    const id = this.sources.push(source); this.sourceIds.set(source, id); return id;
  }
  append(sourceId = 0, start = 0, end = 0): void {
    if (this.length * 3 === this.data.length) {
      const larger = new Uint32Array(this.data.length * 2); larger.set(this.data); this.data = larger;
    }
    const offset = this.length++ * 3;
    this.data[offset] = sourceId; this.data[offset + 1] = start; this.data[offset + 2] = end;
  }
  appendFrom(units: SourceUnits, index: number): void {
    const source = units.sourceAt(index);
    if (source) this.append(this.register(source), units.startAt(index), units.endAt(index));
    else this.append();
  }
  pop(): void { if (this.length) this.length--; }
  finish(): SourceUnits { return new SourceUnits(Object.freeze(this.sources), this.data.slice(0, this.length * 3)); }
}
