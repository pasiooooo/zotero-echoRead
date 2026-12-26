// SPDX-License-Identifier: AGPL-3.0-only
import { profileIdentity } from "./profiles";
import type { ProfileConfig, SpeechProfile, TranslationProfile } from "./types";

type Profile = SpeechProfile | TranslationProfile;
const profiles = (config: ProfileConfig): Profile[] => [...config.speechProfiles, ...config.translationProfiles];

// Snapshots are bounded, pane-local and never serialized to preferences.
// Do not retain API keys in the history, including legacy projections.
export function historySnapshot(source: ProfileConfig): ProfileConfig {
  const result = structuredClone(source);
  result.fish.key = ""; result.translation.key = "";
  for (const profile of profiles(result)) {
    profile.key = ""; delete profile.keyEndpoint;
    // Model/voice discovery is ephemeral. Reuse only a matching current catalog.
    if ("voiceCatalog" in profile) profile.voiceCatalog = [];
  }
  return result;
}
export function restoreSnapshot(snapshot: ProfileConfig, current: ProfileConfig): ProfileConfig {
  const result = structuredClone(snapshot), known = profiles(current);
  for (const profile of profiles(result)) {
    if (!profile.baseUrl) continue;
    const prior = known.find(candidate => candidate.id === profile.id);
    if (!prior?.baseUrl || profileIdentity(prior) !== profileIdentity(profile)) continue;
    profile.key = prior.key; profile.keyEndpoint = prior.keyEndpoint;
    if ("voiceCatalog" in profile && "voiceCatalog" in prior) profile.voiceCatalog = structuredClone(prior.voiceCatalog);
  }
  return result;
}

export type Direction = "undo" | "redo";
const sharedFlags = ["selectionLocalSpeech", "selectionSpeechEnabled", "selectionTranslationEnabled", "translationEnabled"] as const;
type Step = { snapshot: ProfileConfig; unchanged: (typeof sharedFlags[number])[] };
export class PreferenceHistory {
  private undo: Step[] = [];
  private redo: Step[] = [];
  can(direction: Direction) { return this[direction].length > 0; }
  target(direction: Direction, current: ProfileConfig) {
    const step = this[direction].at(-1);
    if (!step) return;
    const result = restoreSnapshot(step.snapshot, current);
    // A settings history entry owns only the switches changed by that edit.
    // Earlier unrelated edits must not reverse newer toolbar changes.
    for (const field of step.unchanged) result[field] = current[field];
    return result;
  }
  // Advance the cursor only after the corresponding preferences write succeeds.
  record(before: ProfileConfig, direction?: Direction, after?: ProfileConfig) {
    if (direction) this[direction].pop();
    else this.redo.length = 0;
    const stack = direction === "undo" ? this.redo : this.undo;
    stack.push({ snapshot: historySnapshot(before), unchanged: sharedFlags.filter(field => after && before[field] === after[field]) });
    if (stack.length > 30) stack.shift();
  }
  clear() { this.undo.length = this.redo.length = 0; }
}
