// SPDX-License-Identifier: AGPL-3.0-only
import { apiEndpoint, boundedBytes, InvalidReply, modelsEndpoint, responseError, withRetry } from "./http";
import { listVoices } from "./fish";
import { languageCode } from "./profiles";
import { containerEnd } from "./model-output";
import type { Fetcher, SpeechProfile, Voice } from "./types";

export async function apiJSON(url: string, key: string, signal: AbortSignal, fetcher: Fetcher = fetch, body?: unknown,
  options: { diagnostics?: boolean } = {}): Promise<any> {
  const response = await fetcher(url, { method: body === undefined ? "GET" : "POST", redirect: "error", signal,
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) {
    const error = responseError(response, !!options.diagnostics);
    if (options.diagnostics) {
      try {
        const detail = new TextDecoder().decode(await boundedBytes(response, 16_384)).trim();
        if (detail) { error.message += ": " + detail.slice(0, 2000); Object.assign(error, { responseExcerpt: detail.slice(0, 16_384) }); }
      } catch { /* Preserve the HTTP status even when its error body is unreadable. */ }
    }
    throw error;
  }
  let text = "";
  try { text = new TextDecoder().decode(await boundedBytes(response, 2 * 1024 * 1024)); return JSON.parse(text); }
  catch (error) {
    if (error instanceof InvalidReply) throw error;
    const invalid = new InvalidReply("API returned invalid JSON");
    if (options.diagnostics) Object.assign(invalid, { responseExcerpt: text.slice(0, 128_000),
      apiJSONFailure: /^\s*[\[{]/u.test(text) && containerEnd(text, text.search(/\S/u)) < 0 ? "unclosed" : "malformed" });
    throw invalid;
  }
}
export async function discoverModels(baseUrl: string, key: string, signal: AbortSignal, fetcher: Fetcher = fetch): Promise<string[]> {
  return withRetry(async requestSignal => {
    const value = await apiJSON(modelsEndpoint(baseUrl), key, requestSignal, fetcher);
    if (!Array.isArray(value?.data)) throw new InvalidReply("模型列表格式无效，可继续手动填写模型。");
    return [...new Set<string>(value.data.filter((v: any) => typeof v?.id === "string" && v.id.length <= 200).map((v: any) => v.id))].slice(0, 2000);
  }, signal);
}
export async function discoverSpeechModels(profile: SpeechProfile, signal: AbortSignal, fetcher: Fetcher = fetch): Promise<string[]> {
  if (profile.protocol === "fish") {
    if (new URL(profile.baseUrl).origin !== "https://api.fish.audio") throw new Error("Fish 协议只允许官方 API 地址。");
    return withRetry(async requestSignal => {
      // This is a public catalog. The account credential must not be forwarded.
      const value = await apiJSON("https://api.fish.audio/compat/v1/models", "", requestSignal, fetcher);
      if (!Array.isArray(value?.data)) throw new InvalidReply("Fish 模型列表格式无效，可继续手动填写模型。");
      return [...new Set<string>(value.data.filter((model: any) => model?.architecture?.modality === "text->speech"
        && typeof model.id === "string" && /^fish-audio\/[\w.-]{1,180}$/.test(model.id))
        .map((model: any) => model.id.slice("fish-audio/".length)))].slice(0, 2000);
    }, signal);
  }
  if (profile.protocol === "index") return withRetry(async requestSignal => {
    const value = await apiJSON(apiEndpoint(profile.baseUrl, "/l4r/v1/capabilities"), profile.key, requestSignal, fetcher);
    if (value?.protocolVersion !== 1 || typeof value.model !== "string" || !value.model.trim() || value.model.length > 200) {
      throw new InvalidReply("Index bridge 未报告已部署的模型，可继续手动填写模型。");
    }
    return [value.model.trim()];
  }, signal);
  return discoverModels(profile.baseUrl, profile.key, signal, fetcher);
}
export function builtinVoices(profile: SpeechProfile): Voice[] {
  const names = profile.protocol === "openai-realtime" ? ["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"]
    : /^tts-1(?:-hd)?$/.test(profile.model) ? ["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"]
      : ["alloy", "ash", "ballad", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer", "verse", "marin", "cedar"];
  return names.map(id => ({ id, name: id, languages: ["mul"], source: "documented" }));
}
export async function discoverVoices(profile: SpeechProfile, signal: AbortSignal, fetcher: Fetcher = fetch): Promise<{ voices: Voice[]; limited: boolean }> {
  if (profile.protocol === "fish") {
    if (new URL(profile.baseUrl).origin !== "https://api.fish.audio") throw new Error("Fish 协议只允许官方 API 地址；其他服务请明确选择相应协议。");
    return listVoices(profile.key, signal, fetcher);
  }
  if (profile.protocol !== "index") return { voices: builtinVoices(profile), limited: false };
  return withRetry(async requestSignal => {
    const value = await apiJSON(apiEndpoint(profile.baseUrl, "/l4r/v1/voices"), profile.key, requestSignal, fetcher);
    if (value.protocolVersion !== 1 || !Array.isArray(value.voices)) throw new InvalidReply("Index bridge 协议／音色列表无效。");
    return { voices: value.voices.filter((v: any) => typeof v.id === "string" && typeof v.name === "string" && Array.isArray(v.languages)).slice(0, 1000)
      .map((v: any) => ({ id: v.id, name: v.name, version: typeof v.version === "string" ? v.version : "", languages: v.languages.map(languageCode).filter(Boolean) })), limited: false };
  }, signal);
}
