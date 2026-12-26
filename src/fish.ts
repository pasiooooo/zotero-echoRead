// SPDX-License-Identifier: AGPL-3.0-only
import { boundedBytes, HttpError, InvalidReply, responseError, withRetry } from "./http";
import { languageCode } from "./profiles";
import type { Fetcher, FishConfig, SentenceRef, SpeechClip, TimedText, Timing } from "./types";

export interface FishVoice { id: string; name: string; source: "official" | "own"; languages: string[] }
export async function listVoices(key: string, signal: AbortSignal, fetcher: Fetcher = fetch): Promise<{ voices: FishVoice[]; limited: boolean }> {
  if (!key.trim()) throw new Error("请先填写 Fish API Key，再获取音色。");
  const official = "d8b0991f96b44e489422ca2ddf0bd31d";
  const read = async (source: FishVoice["source"]) => {
    const voices: FishVoice[] = [];
    let more = false;
    for (let page = 1; page <= 5; page++) {
      const url = new URL("https://api.fish.audio/model");
      url.searchParams.set(source === "own" ? "self" : "author_id", source === "own" ? "true" : official);
      url.searchParams.set("page_size", "100"); url.searchParams.set("page_number", String(page));
      const reply = await withRetry(async requestSignal => {
        const response = await fetcher(url.toString(), { redirect: "error", headers: { Authorization: `Bearer ${key}` }, signal: requestSignal });
        if (!response.ok) throw new HttpError(response.status);
        const result = JSON.parse(new TextDecoder().decode(await boundedBytes(response, 2 * 1024 * 1024)));
        if (!Array.isArray(result?.items)) throw new InvalidReply("Fish 音色列表格式无效。");
        return result;
      }, signal, { timeoutMs: 10_000 });
      for (const item of reply.items) {
        if (typeof item?._id !== "string" || !item._id || item._id.length > 200
          || item.type && item.type !== "tts" || item.state && item.state !== "trained" || item.dmca_taken_down === true) continue;
        const languages = Array.isArray(item.languages) ? item.languages : typeof item.language === "string" ? [item.language] : [];
        voices.push({ id: item._id, name: typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 160) : item._id, source,
          languages: [...new Set<string>(languages.map((v: unknown) => typeof v === "string" ? languageCode(v) : undefined).filter(Boolean))] });
      }
      more = reply.has_more === true || Number.isFinite(reply.total) && reply.total > page * 100 || reply.has_more == null && reply.total == null && reply.items.length === 100;
      if (!more) break;
    }
    return { voices, limited: more };
  };
  const replies = await Promise.allSettled([read("official"), read("own")]);
  const results = replies.flatMap(reply => reply.status === "fulfilled" ? [reply.value] : []);
  if (!results.length) throw (replies[0] as PromiseRejectedResult).reason;
  if (signal.aborted) throw new Error("Request cancelled");
  const unique = new Map(results.flatMap(result => result.voices).map(voice => [voice.id, voice]));
  return { voices: [...unique.values()], limited: results.length !== replies.length || results.some(result => result.limited) };
}

export function parseFishStream(stream: string): { audio: Uint8Array; segments: TimedText[] } {
  const chunks: Uint8Array[] = [];
  const snapshots = new Map<number, TimedText[]>();
  const offsets = new Map<number, number>();
  for (const event of stream.replace(/\r\n/g, "\n").split(/\n\n+/)) {
    if (/^event:\s*error\s*$/m.test(event)) throw new InvalidReply("Fish synthesis failed");
    const data = event.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart())
      .filter(line => line && line !== "[DONE]");
    if (!data.length) continue;
    let messages: any[];
    try { messages = [JSON.parse(data.join("\n"))]; }
    catch {
      // Fish also emits one complete JSON packet per data line. Retain standard
      // multiline SSE JSON support, but do not require blank lines between packets.
      try { messages = data.map(line => JSON.parse(line)); }
      catch { throw new InvalidReply("Fish returned malformed timestamp data"); }
    }
    for (const message of messages) {
      if (!message || typeof message !== "object" || Array.isArray(message)) throw new InvalidReply("Fish returned malformed timestamp data");
      if (message.error || message.event === "error" || message.event === "finish" && message.reason === "error") throw new InvalidReply("Fish synthesis failed");
      if (typeof message.audio_base64 === "string" && message.audio_base64) {
        try { chunks.push(Uint8Array.from(atob(message.audio_base64), c => c.charCodeAt(0))); }
        catch { throw new InvalidReply("Fish returned invalid audio data"); }
      }
      const sequence = message.chunk_seq ?? 0;
      if (!Number.isInteger(sequence) || sequence < 0) continue;
      if (message.chunk_audio_offset_sec != null) {
        const offset = Number(message.chunk_audio_offset_sec);
        if (!Number.isFinite(offset) || offset < 0) continue;
        offsets.set(sequence, offset);
      }
      if (!Array.isArray(message.alignment?.segments)) continue;
      const segments = message.alignment.segments.filter((s: any) => s && typeof s.text === "string"
        && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start >= 0 && s.end > s.start)
        .map((s: TimedText) => ({ text: s.text, start: s.start, end: s.end }));
      // Empty finish packets carry no replacement timing data. A correction with actual
      // segments replaces only this chunk; omitted offsets retain its measured position.
      if (segments.length) snapshots.set(sequence, segments);
    }
  }
  const audio = new Uint8Array(chunks.reduce((sum, bytes) => sum + bytes.length, 0));
  let cursor = 0;
  for (const bytes of chunks) { audio.set(bytes, cursor); cursor += bytes.length; }
  if (!audio.length) throw new InvalidReply("Fish returned no audio");
  const segments = [...snapshots].sort(([a], [b]) => a - b).flatMap(([sequence, values]) => {
    const offset = offsets.get(sequence) ?? 0;
    return values.map(value => ({ text: value.text, start: offset + value.start, end: offset + value.end }));
  });
  return { audio, segments };
}

function compact(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export function alignTimings(sentence: SentenceRef, segments: TimedText[]): Timing[] {
  // The table size bounds memory, but not repeated long-prefix comparisons.
  // One shared character-work budget covers normalization, matching and joins
  // in every path. Exhaustion keeps the audio and falls back to sentence level.
  let remainingWork = 2_000_000;
  let exhausted = false;
  const useWork = (amount: number): boolean => {
    if (exhausted || amount > remainingWork) { exhausted = true; return false; }
    remainingWork -= amount;
    return true;
  };
  if (!useWork(sentence.text.length)) return [];
  const tokens: { id: string; key: string }[] = [];
  for (const token of sentence.tokens) {
    const text = sentence.text.slice(token.start, token.end);
    if (!useWork(1 + text.length * 3)) return [];
    const key = compact(text);
    if (key) tokens.push({ id: token.id, key });
  }
  const spoken: (TimedText & { key: string })[] = [];
  for (const segment of segments) {
    if (!useWork(1)) return [];
    if (typeof segment.text !== "string" || !Number.isFinite(segment.start) || !Number.isFinite(segment.end)
      || segment.start < 0 || segment.end <= segment.start) continue;
    if (!useWork(segment.text.length * 3)) return [];
    const key = compact(segment.text);
    if (key) spoken.push({ ...segment, key });
  }
  if (!tokens.length || !spoken.length) return [];

  type Match = { fromSegment: number; nextSegment: number; fromToken: number; nextToken: number };
  const matchAt = (fromSegment: number, fromToken: number): Match | undefined => {
    let nextSegment = fromSegment + 1, nextToken = fromToken + 1;
    let heard = spoken[fromSegment].key, source = tokens[fromToken].key;
    while (true) {
      if (!useWork(heard.length + source.length)) return;
      if (heard === source) return { fromSegment, nextSegment, fromToken, nextToken };
      // Join fragments only until both sides reach complete boundaries. A partly
      // matching phrase cannot supply independent times for its matching words.
      if (source.startsWith(heard) && nextSegment < spoken.length) {
        if (spoken[nextSegment].start < spoken[nextSegment - 1].start) return;
        if (!useWork(heard.length + spoken[nextSegment].key.length)) return;
        heard += spoken[nextSegment++].key;
      } else if (heard.startsWith(source) && nextToken < tokens.length) {
        if (!useWork(source.length + tokens[nextToken].key.length)) return;
        source += tokens[nextToken++].key;
      } else return;
    }
  };
  const timed = (matches: Match[]): Timing[] => {
    const result: Timing[] = [];
    for (const match of matches) {
      const start = spoken[match.fromSegment].start;
      let end = spoken[match.fromSegment].end;
      for (let i = match.fromSegment + 1; i < match.nextSegment; i++) end = Math.max(end, spoken[i].end);
      const tokenIds = tokens.slice(match.fromToken, match.nextToken).map(token => token.id);
      const previous = result.at(-1);
      if (previous && start < previous.start) continue;
      if (previous && start === previous.start) {
        previous.end = Math.max(previous.end, end);
        previous.tokenIds.push(...tokenIds);
        continue;
      }
      // Adjacent service intervals can overlap. Use the next measured boundary;
      // equal starts above remain one phrase, never separately estimated words.
      if (previous && previous.end > start) previous.end = start;
      result.push({ start, end, tokenIds });
    }
    return result;
  };

  // Exact replies, including split words, avoid building the recovery table.
  const matches: Match[] = [];
  let si = 0, ti = 0;
  while (si < spoken.length && ti < tokens.length) {
    const match = matchAt(si, ti);
    if (exhausted) return [];
    if (!match) break;
    matches.push(match); si = match.nextSegment; ti = match.nextToken;
  }
  if (si === spoken.length && ti === tokens.length) return timed(matches);
  matches.length = 0;

  // Local number/abbreviation rewrites must not erase the remaining verified
  // words. Maximize complete source words in order, with bounded memory.
  const width = tokens.length + 1;
  if ((spoken.length + 1) * width <= 1_000_000) {
    const letters = new Uint32Array(width);
    tokens.forEach((token, i) => { letters[i + 1] = letters[i] + token.key.length; });
    const wordWeight = letters[tokens.length] + 1;
    // Equal word counts prefer more verified letters: a "the" fragment of
    // "theory" must not steal an earlier standalone "The" after an omission.
    const weight = (match: Match) => (match.nextToken - match.fromToken) * wordWeight
      + letters[match.nextToken] - letters[match.fromToken];
    const scores = new Float64Array((spoken.length + 1) * width);
    for (let i = spoken.length - 1; i >= 0; i--) {
      for (let j = tokens.length - 1; j >= 0; j--) {
        const match = matchAt(i, j);
        if (exhausted) return [];
        scores[i * width + j] = Math.max(scores[(i + 1) * width + j], scores[i * width + j + 1],
          match ? weight(match) + scores[match.nextSegment * width + match.nextToken] : 0);
      }
    }
    si = 0; ti = 0;
    while (si < spoken.length && ti < tokens.length) {
      const match = matchAt(si, ti);
      if (exhausted) return [];
      const best = scores[si * width + ti];
      if (match && best === weight(match) + scores[match.nextSegment * width + match.nextToken]) {
        matches.push(match); si = match.nextSegment; ti = match.nextToken;
      } else if (scores[(si + 1) * width + ti] === best) si++;
      else ti++;
    }
  } else {
    // Oversized replies still match only whole boundaries in a forward window.
    ti = 0;
    for (si = 0; si < spoken.length && ti < tokens.length; si++) {
      for (let j = ti; j < Math.min(tokens.length, ti + 40); j++) {
        const match = matchAt(si, j);
        if (exhausted) return [];
        if (!match) continue;
        matches.push(match); si = match.nextSegment - 1; ti = match.nextToken;
        break;
      }
    }
  }
  return timed(matches);
}

export async function synthesize(sentence: SentenceRef, config: FishConfig, signal: AbortSignal,
  fetcher: Fetcher = fetch, options: { selection?: boolean; language?: string } = {}): Promise<SpeechClip> {
  if (!config.key || !config.model) throw new Error("Configure the Fish API key and explicit model first");
  return withRetry(async requestSignal => {
    const response = await fetcher("https://api.fish.audio/v1/tts/stream/with-timestamp", {
      method: "POST", redirect: "error", signal: requestSignal,
      headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/json", model: config.model },
      body: JSON.stringify({ text: sentence.text, format: "mp3", mp3_bitrate: 64, latency: options.selection ? "low" : "normal",
        ...(options.selection ? { chunk_length: 100, condition_on_previous_chunks: false, ...(options.language ? { language: options.language } : {}) } : {}),
        ...(config.referenceId ? { reference_id: config.referenceId } : {}) })
    });
    if (!response.ok) throw responseError(response);
    const result = parseFishStream(new TextDecoder().decode(await boundedBytes(response, 48 * 1024 * 1024)));
    const timings = alignTimings(sentence, result.segments);
    return { audio: new Blob([result.audio as BlobPart], { type: "audio/mpeg" }), timings,
      granularity: !timings.length ? "none" : timings.some(t => t.tokenIds.length > 1) ? "phrase" : "word" };
  }, signal);
}
