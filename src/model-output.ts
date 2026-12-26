// SPDX-License-Identifier: AGPL-3.0-only
import { InvalidReply } from "./http";

export function messageText(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw;
  if (!Array.isArray(raw)) return;
  const parts = raw.filter(part => part?.type === "text" || part?.type === "output_text");
  if (parts.length) return parts.map(part => typeof part.text === "string" ? part.text : "").join("");
}

/** Called only outside JSON. Keep the short tag name across chunks, never its attributes or content. */
export class ReasoningBoundary {
  private tag = "";
  private stack: string[] = [];
  private attributes = false;
  private mismatch = false;
  get incomplete() { return this.mismatch || !!this.stack.length || this.attributes || /^<\/?(think|analysis)$/u.test(this.tag); }

  visible(c: string): boolean {
    if (this.attributes) { this.attributes = c !== ">"; return false; }
    if (this.tag) {
      const name = /^<(\/?)(think|analysis)$/u.exec(this.tag);
      if (name && !/\w/u.test(c)) {
        if (name[1]) this.mismatch ||= this.stack.pop() !== name[2];
        else this.stack.push(name[2]);
        this.attributes = c !== ">"; this.tag = "";
        return false;
      }
      this.tag += c.toLowerCase();
      if (["<think", "</think", "<analysis", "</analysis"].some(prefix => prefix.startsWith(this.tag))) return false;
      this.tag = "";
    }
    if (c === "<") { this.tag = "<"; return false; }
    return !this.stack.length && !this.mismatch;
  }
}

export function passageText(text: string): string {
  const boundary = new ReasoningBoundary();
  let start = 0, opening = 0, visible = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "<" && !boundary.incomplete) opening = i;
    if (!boundary.visible(text[i]) && text[i] === ">" && !boundary.incomplete) {
      visible += text.slice(start, opening);
      start = i + 1;
    }
  }
  return boundary.incomplete ? "" : (visible + text.slice(start)).trim();
}

/** End-exclusive UTF-16 position, -1 for an unfinished parent, zero for mismatched delimiters. */
export function containerEnd(text: string, start: number): number {
  const stack: string[] = [];
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted) {
      if (c === "{" || c === "[") stack.push(c);
      if (c === "}" || c === "]") {
        if (stack.pop() !== (c === "}" ? "{" : "[")) return 0;
        if (!stack.length) return i + 1;
      }
    }
  }
  return -1;
}

export function parseModelJSON(text: string): any {
  try { return JSON.parse(text); } catch { /* Only a trailing comma outside strings is repairable. */ }
  let quoted = false, from = 0, result = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c === ",") {
      let next = i + 1;
      while (next < text.length && /\s/u.test(text[next])) next++;
      if (text[next] === "}" || text[next] === "]") { result += text.slice(from, i); from = i + 1; }
    }
  }
  return JSON.parse(result + text.slice(from));
}

/** A complete translation can survive damaged glosses. Grammar requires every outer container to close. */
export function modelValues(text: string, kind: "translation" | "analysis") {
  const strict = kind === "analysis", boundary = new ReasoningBoundary(), values: unknown[] = [];
  let redundantClosing = false, containers = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!boundary.visible(c)) continue;
    if (strict && (c === "}" || c === "]")) {
      if (c === "]" && values.length === 2 && !text.slice(i + 1).trim()) { redundantClosing = true; break; }
      throw new InvalidReply("结构分析包含未匹配的 JSON 结束符。");
    }
    if (c !== "{" && !(strict && c === "[")) continue;
    const end = containerEnd(text, i);
    if (end <= 0) {
      if (!strict) break;
      throw new InvalidReply(end ? "结构分析包含未闭合的外层 JSON，响应可能被截断。" : "结构分析的 JSON 外层结构不匹配。");
    }
    if (strict && ++containers > 32) throw new InvalidReply("结构分析包含过多独立 JSON 结果。");
    try { values.push(parseModelJSON(text.slice(i, end))); } catch { /* Ignore non-JSON examples in prose. */ }
    i = end - 1;
  }
  if (strict && boundary.incomplete) throw new InvalidReply("结构分析的思考内容边界无效，未返回完整有效的 JSON。");
  return { values, redundantClosing };
}
