// SPDX-License-Identifier: AGPL-3.0-only
import type { SourceUnits } from "./source-units";
export interface SdtNode {
  type?: string;
  text?: string;
  content?: SdtNode[];
  flowClass?: string;
  previousPart?: number[];
  nextPart?: number[];
  anchor?: { pageRects?: number[][]; textMap?: string };
}
export interface Structure { content: SdtNode[] }
export interface SourceSpan { node: SdtNode; ref: number[]; start: number; end: number }
export interface TokenRef { id: string; text: string; start: number; end: number }
export interface SentenceRef {
  id: string;
  text: string;
  paragraphId: string;
  paragraphText: string;
  paragraphStart: number;
  contextComplete: boolean;
  selectionFragment?: boolean;
  tokens: TokenRef[];
  units: SourceUnits;
}
export interface DocumentModel { sentences: SentenceRef[] }
export type Rect = [number, number, number, number];
export interface SourcePosition { pageIndex: number; rects: Rect[]; nextPageRects?: Rect[] }
export interface Gloss { tokenIds: string[]; meaning: string }
export interface SentenceInsight { translation: string; glosses: Gloss[]; contextTruncated: boolean }
export interface TimedText { text: string; start: number; end: number }
export interface Timing { start: number; end: number; tokenIds: string[] }
export interface SpeechClip { audio: Blob; timings: Timing[]; granularity?: "none" | "phrase" | "word"; identity?: string; reusableAcrossModes?: boolean; duration?: number }
export interface FishConfig { key: string; model: string; referenceId: string }
export type GlossMode = "word" | "phrase";
export interface TranslationConfig { key: string; baseUrl: string; model: string; targetLanguage?: string; glossMode?: GlossMode; preferredPhrases?: string[] }
export type SpeechProtocol = "fish" | "openai-realtime" | "openai-speech" | "index";
export interface Voice { id: string; name: string; languages: string[]; version?: string; source?: string }
export interface VoiceChoice { voiceId: string; repeatVoiceIds: string[] }
export interface SpeechProfile {
  id: string; name: string; protocol: SpeechProtocol; baseUrl: string; key: string; model: string;
  defaultLanguage: string; voices: Record<string, VoiceChoice>; voiceCatalog: Voice[]; randomRepeat: boolean;
  instructions?: string; keyEndpoint?: string;
}
export interface TranslationProfile extends TranslationConfig { id: string; name: string; keyEndpoint?: string; excludedLanguages?: string[] }
export type ShortcutAction = "toggle" | "previous" | "repeat" | "next" | "stop";
export type ShortcutMap = Record<ShortcutAction, string>;
export interface BufferingConfig { audioConcurrency: number; translationConcurrency: number; seconds: number; bytes: number }
export type PronunciationDictionary = { accent: "us" | "uk" } & (
  { kind: "mdict"; index: string; audio?: string } | { kind: "folder"; audio: string }
);
export interface Config {
  fish: FishConfig; translation: TranslationConfig; consented: boolean;
  schemaVersion?: 2; speechProfiles?: SpeechProfile[]; translationProfiles?: TranslationProfile[];
  activeSpeechProfileId?: string; activeTranslationProfileId?: string; translationEnabled?: boolean; selectionTranslationEnabled?: boolean; selectionSpeechEnabled?: boolean;
  smoothPlayback?: boolean;
  selectionLocalSpeech?: boolean;
  pronunciationDictionary?: PronunciationDictionary;
  selectionDictionaryEnabled?: boolean;
  dictionaryDarkMode?: boolean;
  expandDictionaryAudio?: boolean;
  selectionSpeechExcludedLanguages?: string[];
  shortcuts?: ShortcutMap; buffering?: BufferingConfig;
}
export interface ProfileConfig extends Config {
  settingsLanguage?: "auto" | "en-US" | "zh-CN";
  schemaVersion: 2; speechProfiles: SpeechProfile[]; translationProfiles: TranslationProfile[];
  activeSpeechProfileId: string; activeTranslationProfileId: string; translationEnabled: boolean; selectionTranslationEnabled: boolean; selectionSpeechEnabled: boolean;
  smoothPlayback: boolean;
  selectionLocalSpeech: boolean;
  selectionSpeechExcludedLanguages: string[];
  shortcuts: ShortcutMap; buffering: BufferingConfig;
}
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
