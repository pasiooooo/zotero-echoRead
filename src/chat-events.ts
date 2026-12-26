// SPDX-License-Identifier: AGPL-3.0-only
import { cancelled, discardBody, InvalidReply } from "./http";
import { messageText } from "./model-output";

type Publish = (content: string, snapshot: boolean) => void;
const byteLimit = 2 * 1024 * 1024;

// Accept standard SSE, indented multi-line data, and compatible gateways
// emitting one complete data object per line without a blank separator.
class ChatEvents {
  done = false;
  content = "";
  finishReason?: string;
  private pending = "";
  private endedWithCR = false;
  private multiline: string[] = [];
  constructor(private publish: Publish) {}

  append(chunk: string, last: boolean) {
    // A CRLF split across transport chunks is one newline, never a blank event.
    if (this.endedWithCR && chunk.startsWith("\n")) chunk = chunk.slice(1);
    if (chunk) this.endedWithCR = chunk.endsWith("\r");
    // Only scan new bytes for line breaks. A large, split data line need
    // not be rescanned on every chunk while it is still incomplete.
    const lines = chunk.split(/\r\n|\r|\n/u);
    lines[0] = this.pending + lines[0];
    this.pending = last ? "" : lines.pop()!;
    for (const line of lines) {
      if (this.done) return;
      if (!line.trim()) { this.flush(); continue; }
      if (/^event:\s*error\s*$/u.test(line)) throw new InvalidReply("翻译服务返回流错误。");
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      if (data === "[DONE]") { this.flush(); this.done = true; return; }
      if (this.multiline.length) { this.multiline.push(data); continue; }
      let value;
      try { value = JSON.parse(data); }
      catch { this.multiline.push(data); continue; }
      this.accept(value);
    }
    if (last || this.pending.length <= 80 && /^data:\s*\[DONE\]\s*$/u.test(this.pending)) {
      this.flush(); this.done = true;
    }
  }
  private flush() {
    if (!this.multiline.length) return;
    let event;
    try { event = JSON.parse(this.multiline.join("\n")); }
    catch { throw new InvalidReply("翻译流包含无效事件。"); }
    this.multiline = []; this.accept(event);
  }
  private accept(value: any) {
    if (value?.error) throw new InvalidReply("翻译服务返回流错误。");
    const choice = value?.choices?.[0];
    if (!choice) return;
    const delta = messageText(choice.delta?.content), message = messageText(choice.message?.content);
    // Some adapters label an entire growing JSON document as a delta. Never
    // deduplicate ordinary repeated words or assume a partial suffix overlaps.
    const cumulative = !!delta && !!this.content && delta.startsWith(this.content)
      && (/^\s*\{\s*"translation"/u.test(delta) || delta.length < 24 && delta.startsWith("{")
        && '{"translation"'.startsWith(delta.replace(/^\{\s*/u, "{")));
    const snapshot = cumulative || !delta && message !== undefined;
    const next = snapshot ? (delta || message) : delta;
    if (next !== undefined && !(snapshot && next === this.content)) {
      this.content = snapshot ? next : this.content + next;
      if (this.content.length > 1_000_000) throw new InvalidReply("翻译结果超出长度限制。");
      if (next || snapshot) this.publish(next, snapshot);
    }
    if (choice.finish_reason) {
      this.finishReason = choice.finish_reason;
      this.done = true;
    }
  }
}

export async function readTranslation(response: Response, signal: AbortSignal, publish: Publish, ready: () => boolean) {
  if (!response.body) throw new InvalidReply("翻译接口未返回内容。");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  const close = () => discardBody(reader);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let received = 0, buffer = "", mode: "json" | "events" | undefined;
  const events = new ChatEvents((piece, snapshot) => {
    publish(piece, snapshot);
    // A completed sentence can be used even when a provider stalls halfway
    // through the glossary. Heartbeats alone must not occupy a worker forever.
    clearTimeout(timer);
    if (ready()) timer = setTimeout(close, 5000);
  });
  signal.addEventListener("abort", close, { once: true });
  try {
    for (;;) {
      cancelled(signal);
      const { value, done } = await reader.read();
      cancelled(signal);
      received += value?.byteLength || 0;
      if (received > byteLimit) throw new InvalidReply("翻译响应超出内存预算。");
      const chunk = decoder.decode(value, { stream: !done });
      if (!mode && !/\S/u.test(chunk)) {
        if (done) break;
        continue;
      }
      buffer += chunk;
      // Sniff the body. Some proxies use the same Content-Type for both.
      if (!mode) {
        buffer = buffer.trimStart();
        mode = buffer.startsWith("{") || buffer.startsWith("[") ? "json" : "events";
      }
      if (mode === "events") {
        events.append(buffer, done); buffer = "";
        if (events.done) return { content: events.content, finishReason: events.finishReason };
      }
      if (done) break;
    }
    let json;
    try { json = JSON.parse(buffer); } catch { throw new InvalidReply("翻译接口未返回有效 JSON。"); }
    return { content: messageText(json?.choices?.[0]?.message?.content), finishReason: json?.choices?.[0]?.finish_reason as string | undefined };
  } finally {
    clearTimeout(timer); signal.removeEventListener("abort", close); close();
  }
}
