// SPDX-License-Identifier: AGPL-3.0-only
import { cancelled } from "./http";
import { insightKey, Lru, type Providers } from "./engine";
import type { SentenceInsight, SentenceRef } from "./types";

type Progress<T> = (insight: T) => void;
interface Consumer<T> {
  signal: AbortSignal;
  foreground: boolean;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  progress?: Progress<T>;
  abort: () => void;
}
interface Pending<T> {
  controller: AbortController;
  consumers: Set<Consumer<T>>;
  latest?: T;
}
interface AbortGroup { callbacks: Set<() => void>; abort: () => void }

// Concurrent readers share the upstream work, never the lifetime of a subscriber.
export class RequestCache<Q, T> {
  private values: Lru<T>;
  private pending = new Map<string, Pending<T>>();
  private abortGroups = new WeakMap<AbortSignal, AbortGroup>();
  constructor(capacity: number, private key: (request: Q) => string,
    private load: (request: Q, signal: AbortSignal, attempts?: 1 | 2, progress?: Progress<T>) => Promise<T>,
    private prioritize?: (signal: AbortSignal) => void) {
    this.values = new Lru(capacity);
  }

  peek(request: Q): T | undefined {
    const key = this.key(request);
    return this.values.get(key) ?? this.pending.get(key)?.latest;
  }

  async get(request: Q, signal: AbortSignal, attempts?: 1 | 2, progress?: Progress<T>): Promise<T> {
    cancelled(signal);
    const key = this.key(request), cached = this.values.get(key);
    if (cached !== undefined) { this.notify(progress, cached); cancelled(signal); return cached; }
    let job = this.pending.get(key);
    const start = !job;
    if (!job) {
      job = { controller: new AbortController(), consumers: new Set() };
      this.pending.set(key, job);
    }
    const current = job;
    if (attempts === 2 && ![...current.consumers].some(c => c.foreground)) this.prioritize?.(current.controller.signal);
    return new Promise<T>((resolve, reject) => {
      const consumer: Consumer<T> = { signal, foreground: attempts === 2, resolve, reject, progress, abort: () => {
        this.detach(current, consumer); reject(new Error("Request cancelled"));
        if (!current.consumers.size && this.pending.get(key) === current) {
          this.pending.delete(key); current.controller.abort();
        }
      } };
      current.consumers.add(consumer);
      this.attach(consumer);
      if (signal.aborted) { consumer.abort(); return; }
      if (current.latest !== undefined) this.notify(progress, current.latest);
      if (!start) return;
      const publish = (value: T) => {
        if (current.controller.signal.aborted || this.pending.get(key) !== current) return;
        current.latest = value;
        for (const subscriber of [...current.consumers]) {
          if (!subscriber.signal.aborted && current.consumers.has(subscriber)) this.notify(subscriber.progress, value);
        }
      };
      // Attach both outcomes before invoking a provider, including providers that
      // throw synchronously or finish after all consumers have gone away.
      void Promise.resolve().then(() => {
        cancelled(current.controller.signal);
        return this.load(request, current.controller.signal, attempts, publish);
      }).then(value => {
        if (current.controller.signal.aborted || this.pending.get(key) !== current) return;
        this.pending.delete(key);
        this.values.set(key, value);
        for (const subscriber of [...current.consumers]) { this.detach(current, subscriber); subscriber.resolve(value); }
      }, error => {
        if (this.pending.get(key) !== current) return;
        this.pending.delete(key);
        for (const subscriber of [...current.consumers]) { this.detach(current, subscriber); subscriber.reject(error); }
      });
    });
  }

  // Only drop speculative work with no remaining visible subscribers. A
  // foreground lookup may have joined the very same job after it started.
  yieldBackground(except: AbortSignal, isRunning: (signal: AbortSignal) => boolean): void {
    for (const job of this.pending.values()) {
      const signal = job.controller.signal;
      if (signal === except || signal.aborted || !isRunning(signal)) continue;
      const consumers = [...job.consumers];
      if (!consumers.length || consumers.some(c => c.foreground)) continue;
      for (const consumer of consumers) consumer.abort();
      return;
    }
  }

  cancelPending(): void {
    const jobs = [...this.pending.values()];
    this.pending.clear();
    for (const job of jobs) {
      job.controller.abort();
      for (const consumer of [...job.consumers]) { this.detach(job, consumer); consumer.reject(new Error("Request cancelled")); }
    }
  }

  clear(): void { this.cancelPending(); this.values.clear(); }

  private detach(job: Pending<T>, consumer: Consumer<T>): void {
    job.consumers.delete(consumer);
    const group = this.abortGroups.get(consumer.signal);
    if (!group) return;
    group.callbacks.delete(consumer.abort);
    if (!group.callbacks.size) { consumer.signal.removeEventListener("abort", group.abort); this.abortGroups.delete(consumer.signal); }
  }
  private attach(consumer: Consumer<T>): void {
    const signal = consumer.signal;
    let group = this.abortGroups.get(signal);
    if (!group) {
      group = { callbacks: new Set(), abort: () => {
        const callbacks = [...group!.callbacks];
        this.abortGroups.delete(signal); group!.callbacks.clear();
        for (const callback of callbacks) callback();
      } };
      this.abortGroups.set(signal, group); signal.addEventListener("abort", group.abort, { once: true });
    }
    group.callbacks.add(consumer.abort);
  }
  private notify(progress: Progress<T> | undefined, value: T): void {
    try { progress?.(value); } catch { /* One view's callback cannot fail another view's request. */ }
  }
}

export { insightKey };

export class SharedInsightCache extends RequestCache<SentenceRef, SentenceInsight> {
  constructor(insight: Providers["insight"], prioritize?: (signal: AbortSignal) => void, scope = "") {
    super(128, sentence => insightKey(sentence, scope), (sentence, signal, attempts, publish) =>
      insight(sentence, signal, attempts, value => { if (value.translation.trim()) publish?.(value); }), prioritize);
  }
}
