// SPDX-License-Identifier: AGPL-3.0-only
import type { Providers } from "./engine";
import { activeSpeech, profileIdentity, resolveVoice, upgradeConfig, translationTargetLanguage, translationGlossMode, type ResolvedVoice } from "./profiles";
import { speechIdentity, speechProvider } from "./speech";
import { analyze, PROMPT_VERSION } from "./translation";
import { analyzeSelection } from "./selection-analysis";
import { translateSelection } from "./selection-translation";
import type { Config } from "./types";

export interface SessionContext { language: string; voice?: ResolvedVoice; translationOnly?: boolean; selectionSpeech?: boolean }
export type ProviderFactory = (config: Config, context?: SessionContext) => Providers;
export const createProviders: ProviderFactory = (value, context) => {
  const config = upgradeConfig(value);
  const translation = config.translationProfiles.find(p => p.id === config.activeTranslationProfileId);
  // Selection and playback use the same policy even when selection creates the shared cache first.
  // An unconfigured speech profile must still allow translation-only sessions.
  const protocol = config.speechProfiles.find(p => p.id === config.activeSpeechProfileId)?.protocol;
  const includeGlosses = !["openai-realtime", "openai-speech", "index"].includes(protocol || "");
  const requireTranslation = () => {
    if (!translation?.key || !translation.model || !translation.baseUrl) throw new Error("请先配置翻译服务或关闭翻译。");
    return translation;
  };
  let speech: Providers["speech"], audioScope = "";
  if (context?.translationOnly) speech = async () => { throw new Error("划词翻译会话不能生成语音。"); };
  else {
    const profile = activeSpeech(config), voice = context?.voice || resolveVoice(profile, context?.language || "");
    // Standalone pronunciation has no reading-style instructions or paragraph context.
    const speechProfile = context?.selectionSpeech ? { ...profile, instructions: "" } : profile;
    speech = speechProvider(speechProfile, voice, undefined, { selection: context?.selectionSpeech }); audioScope = speechIdentity(speechProfile, voice);
  }
  return {
    speech, streaming: protocol === "fish" && !context?.translationOnly,
    prefetchStreaming: protocol === "fish" && !context?.translationOnly && !context?.selectionSpeech,
    insight: (sentence, signal, attempts, progress) => analyze(sentence, requireTranslation(), signal, undefined, attempts, progress, includeGlosses),
    selectionAnalysis: (request, signal) => analyzeSelection(request, requireTranslation(), signal),
    selectionTranslation: (request, signal) => translateSelection(request, requireTranslation(), signal),
    audioScope,
    insightScope: JSON.stringify([translation?.baseUrl ? profileIdentity(translation) : "", translation?.model || "", translationTargetLanguage(translation?.targetLanguage), translationGlossMode(translation?.glossMode),
      ...(includeGlosses && translation?.glossMode === "phrase" && translation.preferredPhrases?.length ? [translation.preferredPhrases] : []),
      PROMPT_VERSION, includeGlosses ? "glosses" : "translation-only"])
  };
};
