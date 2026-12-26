// SPDX-License-Identifier: AGPL-3.0-only
import { DictionaryError, type LibraryCheck } from "./dictionary";
import type { Caption } from "./preferences-language";

export function audioDecoder(win: Window) {
  const Offline = (win as Window & typeof globalThis).OfflineAudioContext;
  if (!Offline) return;
  return async (audio: Blob) => {
    const context = new Offline(1, 1, 44100);
    const decoded = await context.decodeAudioData(await audio.arrayBuffer());
    if (!decoded.length || !decoded.duration) throw new Error("Empty recording");
  };
}

export function libraryProblem(error: unknown, previous: boolean): Caption {
  const issue = error instanceof DictionaryError ? error.issue : "unreadable";
  const [zh, en] = issue === "multiple" ? ["有多个词典或资源，请用「选词典」指定 MDX 和配套 MDD。", "Multiple dictionaries or archives. Choose the MDX and matching MDD."]
    : issue === "empty" ? ["未找到 MDX 或按单词命名的录音。请选词典所在的文件夹。", "No MDX or word recordings found. Select the folder containing the files."]
    : issue === "invalidAudio" ? ["样本录音无法播放，请检查音频格式。", "Sample recordings could not be played. Check the audio format."]
    : ["无法读取词典，请检查文件是否完整、可访问。", "Could not open the dictionary. Check that the files exist and are readable."];
  return [zh + (previous ? "已保留原词典。" : ""), en + (previous ? " Previous dictionary kept." : "")];
}

export function libraryStatus(check: LibraryCheck | undefined, entries: boolean, speech: boolean, applied = true, selectionSpeech = true): { result: string; caption: Caption } {
  if (!check) return { result: "none", caption: entries ? ["请选择含 MDX 的词典目录。", "Choose a folder containing an MDX."] : "" };
  const { source, entry, recorded, decoded, accent } = check;
  const zh: string[] = [], en: string[] = [];
  let partial = false;
  const add = (a: string, b: string) => { zh.push(a); en.push(b); };
  if (entry && entry !== recorded) add("词条 " + entry, "Entry “" + entry + "”");
  else if (!entry && source.kind === "mdict") { partial = true; add("已打开 MDX，未查到样本词", "MDX opened, no sample entry found"); }
  else if (!entry && entries) { partial = true; add("仅含录音，查词需 MDX", "Recordings only. Choose an MDX for entries"); }
  if (recorded) {
    const [a, b] = accent === "us" ? ["美音", "American"] : accent === "uk" ? ["英音", "British"] : ["录音", "Recording"];
    const same = entry === recorded;
    add(recorded + (same ? " 词条可查，" : " ") + a + (decoded ? "可播放" : "已找到"),
      "“" + recorded + "” " + (same ? "entry found, " : "") + b + " " + (decoded ? "audio playable" : "audio found"));
    if (!decoded) partial = true;
  } else if (source.audio) { partial = true; add("样本录音未验证", "Sample audio unverified"); }
  else if (speech) { partial = true; add("未连接 MDD，将用系统语音", "No MDD. Using system speech."); }
  if (!speech && recorded) {
    if (!selectionSpeech) add("划选自动发音未启用", "Speak selected text is off");
    else add("单词本机快读未启用", "Local voice for single words is off");
  }
  if (!entries && entry) add("查词面板未启用", "Entry panel off");
  if (!applied) return { result: "pending", caption: ["文件已检测，新设置尚未生效。", "Files checked. Changes have not taken effect."] };
  const result = partial ? "partial" : "verified";
  const active = entries && entry || speech && recorded && decoded;
  const prefix = partial ? ["已连接", "Connected"] : active ? ["已生效", "Active"] : ["检测通过", "Verified"];
  return { result, caption: [prefix[0] + " · " + zh.join(" · "), prefix[1] + " · " + en.join(" · ")] };
}
