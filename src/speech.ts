// SPDX-License-Identifier: AGPL-3.0-only
import { apiEndpoint, boundedBytes, cancelled, HttpError, InvalidReply, responseError, withRetry } from "./http";
import type { Providers } from "./engine";
import { FISH_SHORT_TEXT, synthesize } from "./fish";
import { profileIdentity, type ResolvedVoice } from "./profiles";
import { realtimeSpeech } from "./realtime";
import type { Fetcher, SpeechClip, SpeechProfile } from "./types";

export function speechIdentity(profile: SpeechProfile, voice: ResolvedVoice): string {
  return JSON.stringify([profileIdentity(profile), profile.model, voice.voiceId, voice.language, voice.version, profile.instructions || ""]);
}
export function speechProvider(value: SpeechProfile, selected: ResolvedVoice, fetcher: Fetcher = fetch, options: { selection?: boolean } = {}): Providers["speech"] {
  const profile: SpeechProfile = JSON.parse(JSON.stringify(value)); const voice = { ...selected };
  const identity = speechIdentity(profile, voice);
  return async (sentence, signal, stream) => {
    cancelled(signal);
    if (!profile.model || !profile.key) throw new Error("请明确填写语音模型与 API Key／服务令牌。");
    let clip: SpeechClip;
    let reusableAcrossModes = sentence.text.length <= FISH_SHORT_TEXT;
    if (profile.protocol === "fish") {
      if (new URL(profile.baseUrl).origin !== "https://api.fish.audio") throw new Error("Fish 协议只允许官方 API 地址。");
      if (options.selection) {
        try { clip = await synthesize(sentence, { key: profile.key, model: profile.model, referenceId: voice.voiceId }, signal, fetcher, { selection: true, language: voice.language, stream }); }
        catch (error) {
          // Only explicit endpoint-unavailable responses justify losing alignment.
          if (!(error instanceof HttpError) || ![404, 405, 501].includes(error.status)) throw error;
          reusableAcrossModes = false;
          clip = await withRetry(async requestSignal => {
            const response = await fetcher("https://api.fish.audio/v1/tts", { method: "POST", redirect: "error", signal: requestSignal,
              headers: { Authorization: `Bearer ${profile.key}`, "Content-Type": "application/json", model: profile.model },
              body: JSON.stringify({ text: sentence.text, ...(voice.voiceId ? { reference_id: voice.voiceId } : {}), format: "mp3", mp3_bitrate: 64,
                latency: "low", chunk_length: FISH_SHORT_TEXT, condition_on_previous_chunks: false }) });
            if (!response.ok) throw responseError(response);
            const type = response.headers.get("Content-Type")?.split(";")[0];
            if (!type?.startsWith("audio/")) throw new InvalidReply("Fish 发音服务没有返回音频。");
            const bytes = await boundedBytes(response);
            if (!bytes.length) throw new InvalidReply("Fish 发音服务返回空音频。");
            return { audio: new Blob([bytes as BlobPart], { type }), timings: [], granularity: "none" as const };
          }, signal);
        }
      } else clip = await synthesize(sentence, { key: profile.key, model: profile.model, referenceId: voice.voiceId }, signal, fetcher, { language: voice.language, stream });
    } else if (profile.protocol === "openai-realtime") {
      if (!voice.voiceId) throw new Error("请明确选择 Realtime 音色。");
      clip = await realtimeSpeech(sentence, profile, voice, signal, fetcher);
    } else {
      if (!voice.voiceId) throw new Error("请明确选择当前语言的音色。");
      if (profile.protocol === "openai-speech" && /realtime|^gpt-live/.test(profile.model)) throw new Error("Realtime／Live 模型不能用于 /audio/speech，请选择相应协议。");
      if (profile.protocol === "openai-speech" && sentence.text.length > 4096) throw new Error("当前句超过 Speech 接口的 4096 字符限制。");
      clip = await withRetry(async requestSignal => {
        const index = profile.protocol === "index";
        const requestId = crypto.randomUUID();
        const body = index ? { requestId, text: sentence.text, model: profile.model, voiceId: voice.voiceId, language: voice.language }
          : { model: profile.model, input: sentence.text, voice: voice.voiceId, response_format: "mp3", speed: 1,
            ...(profile.instructions && !/^tts-1(?:-hd)?$/.test(profile.model) ? { instructions: profile.instructions } : {}) };
        const cancel = () => {
          const timeout = new AbortController(); const timer = setTimeout(() => timeout.abort(), 3000);
          void fetcher(apiEndpoint(profile.baseUrl, "/l4r/v1/requests/" + requestId), { method: "DELETE", redirect: "error",
            headers: { Authorization: `Bearer ${profile.key}` }, signal: timeout.signal }).catch(() => {}).finally(() => clearTimeout(timer));
        };
        if (index) requestSignal.addEventListener("abort", cancel, { once: true });
        try {
          const response = await fetcher(apiEndpoint(profile.baseUrl, index ? "/l4r/v1/synthesize" : "/audio/speech"), {
            method: "POST", redirect: "error", signal: requestSignal, headers: { Authorization: `Bearer ${profile.key}`, "Content-Type": "application/json" }, body: JSON.stringify(body)
          });
          if (!response.ok) throw responseError(response);
          const type = response.headers.get("Content-Type")?.split(";")[0];
          if (!type?.startsWith("audio/")) throw new InvalidReply("语音服务没有返回音频。");
          if (index) {
            let actual;
            try { actual = JSON.parse(decodeURIComponent(response.headers.get("X-L4R-Identity") || "")); }
            catch { throw new InvalidReply("Index 音频缺少可验证的生成身份。"); }
            if (actual.requestId !== requestId || actual.model !== profile.model || actual.voiceId !== voice.voiceId
              || actual.language !== voice.language || actual.voiceVersion !== voice.version) throw new InvalidReply("Index 返回了其他请求／音色／语言／参考版本的音频。");
          }
          const bytes = await boundedBytes(response);
          if (!bytes.length) throw new InvalidReply("语音服务返回空音频。");
          return { audio: new Blob([bytes as BlobPart], { type }), timings: [], granularity: "none" as const };
        } finally { requestSignal.removeEventListener("abort", cancel); }
      }, signal);
    }
    return { ...clip, identity, reusableAcrossModes };
  };
}
