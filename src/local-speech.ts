// SPDX-License-Identifier: AGPL-3.0-only
import { languageCode } from "./profiles";
import { delay } from "./http";
import type { Recording } from "./dictionary";
import type { AudioOutput } from "./engine";
import type { SelectionSpeechTracking } from "./selection-speech";

/** Only voices explicitly reported as device-local are eligible. Never
 * fall through to the default (potentially remote) voice or a paid API. */
export async function speakLocally(tracking: SelectionSpeechTracking, language: string, signal: AbortSignal,
  current: () => boolean, started: () => void): Promise<void> {
  const win = tracking.window as Window & typeof globalThis;
  const engine = win.speechSynthesis;
  if (!engine || !win.SpeechSynthesisUtterance) throw new Error("当前阅读器不支持本机语音。可在阅读设置中关闭本机快读。");
  const voiceForLanguage = () => {
    const matches = engine.getVoices().filter(v => v.localService === true && languageCode(v.lang) === language);
    return matches.find(v => v.default) || matches[0];
  };
  // The first voice list may be empty while the OS starts its speech service.
  let voice = voiceForLanguage();
  for (let i = 0; !voice && i < 8 && current(); i++) {
    await delay(75, signal); voice = voiceForLanguage();
  }
  if (!current()) return;
  if (!voice) throw new Error(`未找到本机 ${language} 语音。请安装对应语音包，或在阅读设置中关闭本机快读。`);
  // The queue belongs to this viewer. A prior utterance may still be
  // finishing after cancellation. Never cancel speech started by others.
  for (let i = 0; (engine.speaking || engine.pending) && i < 6 && current(); i++) await delay(25, signal);
  if (!current()) return;
  if (engine.speaking || engine.pending || engine.paused) throw new Error("本机语音正忙，请稍后重试。");
  const utterance = new win.SpeechSynthesisUtterance(tracking.sentence.text);
  utterance.voice = voice; utterance.lang = voice.lang;
  await new Promise<void>((resolve, reject) => {
    let settled = false, active = false;
    const highlight = (ids: string[]) => {
      try { tracking.tokens(ids); } catch { /* The source page can be unloaded. */ }
    };
    const finish = (error?: string, cancel = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog); signal.removeEventListener("abort", stop);
      utterance.onstart = utterance.onend = utterance.onboundary = utterance.onerror = null;
      if (cancel) { try { engine.cancel(); } catch { /* viewer closed */ } }
      highlight([]);
      if (error) reject(new Error(error)); else resolve();
    };
    const stop = () => finish(undefined, true);
    let watchdog = setTimeout(() => finish("本机语音启动超时，请重试。", true), 5000);
    const start = () => {
      if (!current()) { stop(); return; }
      if (!active && !settled) {
        active = true; clearTimeout(watchdog);
        watchdog = setTimeout(() => finish("本机语音未正常结束，请重试。", true),
          Math.max(15_000, tracking.sentence.text.length * 600));
        started();
      }
    };
    utterance.onstart = start;
    utterance.onboundary = event => {
      if (settled) return;
      start();
      if (settled || event.name !== "word") return;
      const token = tracking.sentence.tokens.find(t => t.start === event.charIndex);
      highlight(token ? [token.id] : []);
    };
    utterance.onerror = () => finish("本机发音失败，请检查系统语音设置。");
    utterance.onend = () => finish();
    signal.addEventListener("abort", stop, { once: true });
    try { engine.speak(utterance); }
    catch { finish("本机发音失败，请检查系统语音设置。"); }
  });
}

// Return false only for failures before playback. A cancelled or already
// audible clip must never trigger another voice on top of a new selection.
export function playRecording(recording: Recording, tracking: SelectionSpeechTracking, create: () => AudioOutput,
  signal: AbortSignal, current: () => boolean, started: () => void): Promise<boolean> {
  if (signal.aborted || !current()) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    let output: AudioOutput | undefined, settled = false, playing = false;
    let timer = setTimeout(() => finish(true), 1800);
    const cancel = () => finish(false);
    function finish(failed: boolean) {
      if (settled) return;
      settled = true; clearTimeout(timer); signal.removeEventListener("abort", cancel);
      try { output?.stop(); } catch { /* viewer closed */ }
      if (playing) { try { tracking.tokens([]); } catch { /* viewer closed */ } }
      if (failed && playing && current()) reject(new Error("词典录音播放中断，请重试。"));
      else resolve(!failed || !current());
    }
    signal.addEventListener("abort", cancel, { once: true });
    try {
      output = create();
      output.ended = () => finish(!playing);
      output.error = () => finish(true);
      let play: Promise<void>;
      if (output.playRecording) {
        play = output.playRecording(recording.audio, () => !settled && current());
      } else {
        output.load({ audio: recording.audio, timings: [], granularity: "none" });
        if (settled) return;
        output.setRate(1);
        play = output.play();
      }
      void play.then(() => {
        if (settled) return;
        if (!current()) { cancel(); return; }
        playing = true; clearTimeout(timer); timer = setTimeout(() => finish(true), 12_000);
        tracking.recordingStarted?.(recording.accent, recording.baseForm); started();
        try { tracking.tokens(tracking.sentence.tokens.map(token => token.id)); } catch { /* page unloaded */ }
      }).catch(() => finish(true));
    } catch { finish(true); }
  });
}
