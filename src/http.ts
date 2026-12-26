// SPDX-License-Identifier: AGPL-3.0-only
export class HttpError extends Error {
  constructor(public status: number, public retryAfter = 0) { super(`API request failed (HTTP ${status})`); }
}
export class InvalidReply extends Error {}

// A provider's retry window applies to both HTTP and playback-level retries.
// Long cooldowns stay visible instead of being shortened into an early retry.
export function canRetry(error: unknown): boolean {
  if (!(error instanceof HttpError)) return true;
  return error.retryAfter <= 60_000 && ([408, 425, 429].includes(error.status)
    || error.status >= 500 && error.status < 600 && ![501, 505, 511].includes(error.status));
}
export function discardBody(source?: { cancel(): Promise<unknown> } | null): void {
  // Cancelling a reader can wait forever on a stalled peer or another
  // consumer of a tee. Cleanup must not hold a completed answer hostage.
  try { void source?.cancel().catch(() => {}); } catch { /* already closed */ }
}

export function cancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("Request cancelled");
}

export function delay(ms: number, signal: AbortSignal): Promise<void> {
  cancelled(signal);
  return new Promise((resolve, reject) => {
    const done = () => { signal.removeEventListener("abort", abort); resolve(); };
    const timer = setTimeout(done, ms);
    const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(new Error("Request cancelled")); };
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function withRetry<T>(fn: (signal: AbortSignal) => Promise<T>, signal: AbortSignal,
  options: { delayMs?: number; timeoutMs?: number; attempts?: 1 | 2; retry?: () => boolean } = {}): Promise<T> {
  const attempts = options.attempts ?? 2;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let retryDelay = options.delayMs ?? 800;
    cancelled(signal);
    const request = new AbortController();
    // Some adapters never settle after abort. End our wait even if the transport ignores the signal.
    let rejectAttempt!: (error: Error) => void;
    const abort = () => {
      rejectAttempt(new Error(signal.aborted ? "Request cancelled" : "服务响应超时，请稍后重试。"));
      request.abort();
    };
    signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, options.timeoutMs ?? 60_000);
    try {
      const result = await new Promise<T>((resolve, reject) => {
        rejectAttempt = reject;
        fn(request.signal).then(resolve, reject);
      });
      cancelled(request.signal);
      return result;
    }
    catch (error) {
      cancelled(signal);
      if (attempt + 1 >= attempts || !canRetry(error) || options.retry?.() === false) throw error;
      if (error instanceof InvalidReply) retryDelay = 0;
      if (error instanceof HttpError) retryDelay = Math.min(60_000, Math.max(retryDelay, error.retryAfter));
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
    }
    await delay(retryDelay, signal);
  }
  throw new Error("Request failed");
}

export function apiRoot(baseUrl: string): URL {
  const url = new URL(baseUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && local)) || url.username || url.password || url.search || url.hash) {
    throw new Error("Use an HTTPS API root, or HTTP on localhost; do not embed credentials in the URL");
  }
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|audio\/speech|models|realtime)$/, "");
  return url;
}
export function apiEndpoint(baseUrl: string, path: string): string {
  const url = apiRoot(baseUrl);
  url.pathname = url.pathname.replace(/\/+$/, "") + path;
  return url.toString();
}
export const chatEndpoint = (baseUrl: string) => apiEndpoint(baseUrl, "/chat/completions");
export const modelsEndpoint = (baseUrl: string) => apiEndpoint(baseUrl, "/models");
export function responseError(response: Response, readDetails = false): HttpError {
  if (!readDetails) discardBody(response.body);
  const raw = response.headers.get("Retry-After");
  const seconds = raw ? Number(raw) : 0;
  const after = Number.isFinite(seconds) ? seconds * 1000 : Math.max(0, Date.parse(raw || "") - Date.now());
  return new HttpError(response.status, Number.isFinite(after) ? after : 0);
}
export async function boundedBytes(response: Response, limit = 32 * 1024 * 1024): Promise<Uint8Array> {
  if (Number(response.headers.get("Content-Length")) > limit) {
    discardBody(response.body); throw new InvalidReply("API response exceeds the memory budget");
  }
  if (!response.body) throw new InvalidReply("API returned no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new InvalidReply("API response exceeds the memory budget");
      chunks.push(value);
    }
  } finally { discardBody(reader); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}
