// SPDX-License-Identifier: AGPL-3.0-only
import { MDX, MDD } from "js-mdict";
import { recordingForms } from "./dictionary-forms";
import { entryResources, localResources, type Resources } from "./dictionary-resources";
import { assetName, headwordRecordings, listsDerivative, parseDictionaryEntry, recordingAccent, type DictionaryEntry } from "./dictionary-entry";
import type { PronunciationDictionary } from "./types";

type Accent = PronunciationDictionary["accent"];
export interface Recording {
  audio: Blob; accent?: Accent; baseForm?: string;
  alternative?(): Promise<Recording | undefined>;
}
type Index = { lookup(word: string): { definition: string | null } | Promise<{ definition: string | null }> };
type Archive = { locateBytes(key: string): { data: Uint8Array | null } | Promise<{ data: Uint8Array | null }> };
const AUDIO_LIMIT = 1024 * 1024;
const supported = /\.(mp3|ogg|wav|m4a)$/iu;
const localPath = (path: string) => typeof path === "string" && path.length <= 4096
  && /^(?:[a-z]:[\\/]|\/(?![\\/]))/iu.test(path) && !/(?:\0|(?:^|[\\/])\.\.(?:[\\/]|$))/u.test(path);
export function usableDictionary(value?: PronunciationDictionary): value is PronunciationDictionary {
  return !!value && ["us", "uk"].includes(value.accent) &&
    (value.kind === "folder" && localPath(value.audio) || value.kind === "mdict" && localPath(value.index)
      && /\.mdx$/iu.test(value.index) && (value.audio === undefined || localPath(value.audio) && /\.mdd$/iu.test(value.audio)));
}
type LocalIssue = "multiple" | "empty" | "invalidAudio" | "unreadable" | "missing";
export class DictionaryError extends Error {
  constructor(readonly issue: LocalIssue) { super(issue); }
}
export interface LibraryCheck {
  source: PronunciationDictionary;
  // Only a probe of real content qualifies as a verified match.
  entry?: string;
  recorded?: string;
  accent?: Accent;
  decoded?: boolean;
}

export function companion(index: string, children: string[]): string | undefined {
  const stem = (name: string) => name.split(/[\\/]/u).at(-1)!.slice(0, -4).toLowerCase();
  const archives = children.filter(path => /\.mdd$/iu.test(path));
  // Several editions use different punctuation or entirely different filenames.
  return archives.find(path => stem(path) === stem(index)) ??
    (archives.length === 1 && children.filter(p => /\.mdx$/iu.test(p)).length === 1 ? archives[0] : undefined);
}

export async function chooseDictionary(win: Window, kind: "mdict" | "folder" | "audio", accent: Accent,
  titles: { index: string; audio: string; folder: string }, current?: PronunciationDictionary): Promise<PronunciationDictionary | undefined> {
  let FilePicker;
  try { ({ FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs")); }
  catch { ({ FilePicker } = ChromeUtils.importESModule("resource://zotero/filePicker.mjs")); }
  const select = async (title: string, ext?: string): Promise<string | undefined> => {
    const picker = new FilePicker();
    picker.init(win, title, ext ? picker.modeOpen : picker.modeGetFolder);
    if (ext) picker.appendFilter(ext.toUpperCase(), "*." + ext);
    try {
      picker.addToRecentDocs = false;
      if (current) picker.displayDirectory = current.kind === "folder" ? current.audio : PathUtils.parent(current.index);
    } catch { /* Some native pickers use only their own last location. */ }
    if (await picker.show() === picker.returnCancel || !picker.file) return;
    if (!localPath(picker.file)) throw new Error();
    return picker.file;
  };
  if (kind === "audio") {
    if (current?.kind !== "mdict") return;
    const audio = await select(titles.audio, "mdd");
    if (audio) return { ...current, audio };
    return;
  }
  const picked = await select(kind === "folder" ? titles.folder : titles.index, kind === "folder" ? undefined : "mdx");
  if (!picked) return;
  const directory = kind === "folder" ? picked : PathUtils.parent(picked);
  const children = await within<string[]>(IOUtils.getChildren(directory), 10_000);
  const index = kind === "folder" ? singleIndex(children) : picked;
  if (!index) return { kind: "folder", audio: directory, accent };
  let audio = companion(index, children);
  if (!audio && children.some(p => /\.mdd$/iu.test(p))) {
    audio = await select(titles.audio, "mdd");
    if (!audio) return;
  }
  return { kind: "mdict", index, audio, accent };
}

function singleIndex(children: string[]) {
  const indexes = children.filter(p => /\.mdx$/iu.test(p));
  if (indexes.length > 1) throw new DictionaryError("multiple");
  return indexes[0];
}

interface Reference { key: string; accent?: Accent }
const normalizeWord = (word: string) => word.replace(/[’‘]/gu, "'").toLowerCase();
export function recordingReferences(html: string, word: string, accent: Accent, expanded = false): Reference[] {
  // Treat the entry as inert text. Only the MDD API sees these internal keys.
  // Never follow an external URL from a recording reference.
  const found = new Map<string, Reference>();
  const head = normalizeWord(word);
  if (expanded && /\b(?:PronCodes|speaker)\b/u.test(html)) {
    for (const key of headwordRecordings(html, head)) found.set(key, { key, accent: recordingAccent(key) });
  }
  for (const match of html.slice(0, 1024 * 1024).matchAll(/\bsound:\/\/([^"'<>\r\n?#]{1,300})/giu)) {
    let key: string;
    try { key = decodeURIComponent(match[1]).replace(/\\/gu, "/").replace(/^\/+/u, ""); }
    catch { continue; }
    if (!supported.test(key) || /[:\0]|(?:^|\/)\.{1,2}(?:\/|$)/u.test(key) || found.has(key)) continue;
    const path = key.toLowerCase();
    // An LDOCE entry can contain hundreds of additional recordings, including
    // full example sentences, inflections and unrelated linked headwords.
    if (/(?:^|\/)(?:[a-z]*examples?|exas?|exaprons|sentences?|phrases?|collocations?)(?:\/|$)/u.test(path)) continue;
    const base = path.split("/").at(-1)!.replace(supported, "").replace(/^(?:uk|us|br|gb|ame|bre)[_-]/u, "")
      .replace(expanded ? /^(?:brelasde|amelasde|laad|ld[0-9]+|l[23])(?=[a-z])/u : /^(?:brelasde|amelasde|l3)(?=[a-z])/u, "");
    if (base !== head && !(base.startsWith(head) && /^(?:\d+|[_-][a-z0-9_-]+|\d+[_-][a-z0-9_-]+)$/u.test(base.slice(head.length)))) continue;
    found.set(key, { key, accent: recordingAccent(key) });
    if (found.size >= 24) break;
  }
  const rank = (r: Reference) => r.accent === accent ? 0 : !r.accent ? 1 : 2;
  return [...found.values()].sort((a, b) => rank(a) - rank(b));
}

function recording(bytes: Uint8Array, accent?: Accent): Recording | undefined {
  if (bytes.length < 44 || bytes.length > AUDIO_LIMIT) return;
  const prefix = String.fromCharCode(...bytes.subarray(0, 12));
  const type = prefix.startsWith("ID3") || bytes[0] === 255 && (bytes[1] & 224) === 224 ? "audio/mpeg"
    : prefix.startsWith("RIFF") && prefix.endsWith("WAVE") ? "audio/wav"
    : prefix.startsWith("OggS") ? "audio/ogg" : prefix.slice(4, 8) === "ftyp" ? "audio/mp4" : "";
  if (type) return { audio: new Blob([new Uint8Array(bytes)], { type }), accent };
}

// Read another local file only if playback of the preceding one never
// started. Concurrent selections can share the first result without taking
// possible alternatives away from one another.
async function firstRecording(candidates: AsyncGenerator<Recording>, expand: boolean): Promise<Recording | undefined> {
  const result = await candidates.next();
  if (result.done) return;
  if (!expand) return result.value;
  let next: Promise<Recording | undefined> | undefined;
  return { ...result.value, alternative: () => next ||= within(firstRecording(candidates, true), 1100).catch(() => undefined) };
}

async function* headwordClips(archive: Archive, html: string, word: string, accent: Accent, expanded: boolean,
  baseForm?: string): AsyncGenerator<Recording> {
  const refs = recordingReferences(html, word, accent, expanded);
  const options = refs.slice(0, 6);
  if (expanded && options.length === 6 && options.every(r => r.accent === accent)) {
    const other = refs.find(r => r.accent && r.accent !== accent);
    if (other) options.push(other);
  }
  for (const ref of options) {
    try {
      const bytes = (await archive.locateBytes(ref.key)).data;
      const clip = bytes && recording(bytes, ref.accent);
      if (clip) yield baseForm ? { ...clip, baseForm } : clip;
    } catch { /* A broken recording must not hide another usable accent. */ }
  }
}

async function* entryClips(index: Index, archive: Archive, word: string, accent: Accent, expanded: boolean) {
  if (!word || !wordPattern.test(word) || word.length > 80) return;
  const match = await definition(index, word, expanded ? "expanded" : "exact");
  // A redirect can contain audio for the exact inflection. Try the selected
  // word in either accent before considering a different headword.
  if (match) yield* headwordClips(archive, match.value, word, accent, expanded);
  if (!expanded) return;
  const linked = match && normalizeWord(match.key).replace(/[!?]+$/u, "");
  const redirect = linked !== normalizeWord(word) ? linked : undefined;
  const forms = recordingForms(word, redirect);
  // Some dictionaries group related forms under a single recorded head.
  // Require both the internal redirect and an explicit derivative label.
  // A redirect to a synonym or topic alone is never enough.
  if (match && redirect && wordPattern.test(redirect) && !forms.includes(redirect)
    && listsDerivative(match.value, [normalizeWord(word), ...forms])) forms.push(redirect);
  for (const baseForm of forms) {
    const entry = linked === baseForm ? match : await definition(index, baseForm, "expanded");
    if (entry) yield* headwordClips(archive, entry.value, baseForm, accent, true, baseForm);
  }
}

export function lookupEntry(index: Index, archive: Archive, word: string, accent: Accent, expanded = true) {
  return firstRecording(entryClips(index, archive, word, accent, expanded), expanded);
}

async function* folderClips(folder: string, word: string, accent: Accent, expanded: boolean) {
  for (const form of [word, ...(expanded ? recordingForms(word) : [])]) {
    const name = normalizeWord(form);
    if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/iu.test(name)) continue;
    for (const lang of [accent, undefined, accent === "uk" ? "us" as const : "uk" as const]) {
      const dir = lang ? PathUtils.join(folder, lang) : folder;
      for (const ext of [".mp3", ".ogg", ".wav", ".m4a"]) {
        const path = PathUtils.join(dir, name + ext);
        try {
          if (!await IOUtils.exists(path)) continue;
          const bytes = await IOUtils.read(path, { maxBytes: AUDIO_LIMIT + 1 });
          const clip = recording(bytes, lang);
          if (clip) yield form === word ? clip : { ...clip, baseForm: form };
        } catch { /* Continue past an unreadable file or missing folder. */ }
      }
    }
  }
}

function folderLookup(folder: string, word: string, accent: Accent, expanded = false) {
  return firstRecording(folderClips(folder, word, accent, expanded), expanded);
}

// Lazy File slices read only the required blocks, even for multi-GB MDD files.
async function openIndex(source: Extract<PronunciationDictionary, { kind: "mdict" }>, requireArchive = false) {
  const file = (path: string): Promise<File> => Zotero.getMainWindow().File.createFromFileName(path);
  const [index, archive] = await Promise.all([
    file(source.index).then(blob => MDX.create(blob, { lazy: true })),
    source.audio ? file(source.audio).then(blob => MDD.create(blob, { lazy: true })).catch(error => {
      // A moved archive should not disable the readable MDX. Explicit
      // selection and rechecks still report a broken pair.
      if (requireArchive) throw error;
      return undefined;
    }) : undefined
  ]);
  // A definition and its recording are requested together. Coalesce only
  // the concurrent block read, without retaining entries after completion.
  const reads = new Map<string, ReturnType<Index["lookup"]>>();
  const shared: Index = { lookup(word) {
    const previous = reads.get(word);
    if (previous) return previous;
    const pending = Promise.resolve(index.lookup(word)).finally(() => reads.delete(word));
    reads.set(word, pending); return pending;
  } };
  return { index: shared, archive, resources: localResources(source.index, archive) };
}

type Session = {
  identity: string; opened?: ReturnType<typeof openIndex>;
  jobs: Map<string, Promise<Recording | undefined>>; retryAt: number;
  entries: Map<string, Promise<DictionaryEntry | undefined>>;
  resolved?: Promise<PronunciationDictionary>;
};
let session: Session | undefined;
export function clearDictionary(): void { session = undefined; }
function getSession(source: PronunciationDictionary): Session {
  const identity = JSON.stringify(source);
  if (session?.identity !== identity) session = { identity, jobs: new Map(), entries: new Map(), retryAt: 0 };
  return session;
}
// Limit shared work, not just the caller's wait. A stalled disk must not
// permanently consume an in-flight slot, including after a reconnect.
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Dictionary not available")), ms);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
function getIndex(state: Session, source: Extract<PronunciationDictionary, { kind: "mdict" }>) {
  return state.opened ??= within(openIndex(source), 10_000).catch(error => {
    state.retryAt = Date.now() + 10_000; state.opened = undefined; throw error;
  });
}

// A folder saved by pre.3 may actually be an MDict directory. Detect that
// once per session so users need not reselect a previously saved folder.
function resolveLibrary(state: Session, source: PronunciationDictionary) {
  if (source.kind !== "folder" || typeof IOUtils.getChildren !== "function") return Promise.resolve(source);
  return state.resolved ??= within<string[]>(IOUtils.getChildren(source.audio), 10_000).then(children => {
    const index = singleIndex(children);
    if (!index) return source;
    const audio = companion(index, children);
    if (!audio && children.some(p => /\.mdd$/iu.test(p))) throw new DictionaryError("multiple");
    if (!localPath(index) || audio && !localPath(audio)) throw new DictionaryError("unreadable");
    return { kind: "mdict" as const, index, audio, accent: source.accent };
  }).catch(error => { state.resolved = undefined; throw error; });
}

const wordPattern = /^[a-z]+(?:['’‘-][a-z]+)*$/iu;
async function definition(index: Index, word: string, audio?: "exact" | "expanded") {
  const lower = normalizeWord(word);
  const title = lower[0].toUpperCase() + lower.slice(1);
  // Uppercase titles can contain names like EDMONTON. Never turn a short
  // acronym into a different word such as US → us or IT → it.
  const caps = audio && /^[A-Z]{2,}$/u.test(word);
  const forms = caps && (audio === "exact" || word.length < 5) ? [word] : [word, lower, title];
  const seen = new Set<string>();
  for (const form of new Set(forms)) {
    let key = form;
    for (let depth = 0; depth < 5 && !seen.has(key); depth++) {
      seen.add(key);
      const value = (await index.lookup(key)).definition;
      if (!value) break;
      if (!value.startsWith("@@@LINK=")) return { key, value };
      // Only follow bounded internal word links. Recording selection
      // independently verifies the requested pronunciation.
      const target = value.slice(8, 160).replace(/[\0\r\n]/gu, "").trim();
      if (value.length > 160 || !/^[\p{L}\p{N}][\p{L}\p{N} ’'!?.-]{0,94}$/u.test(target)) break;
      if (audio === "exact" && (depth || normalizeWord(target).replace(/[!?]+$/u, "") !== lower)) break;
      key = target;
    }
  }
}

export async function readEntry(index: Index, word: string): Promise<DictionaryEntry | undefined> {
  const match = await definition(index, word);
  return match && parseDictionaryEntry(match.value, match.key);
}

type Decoder = (audio: Blob) => Promise<void>;
async function testLibrary(source: PronunciationDictionary, decode?: Decoder): Promise<LibraryCheck> {
  const result: LibraryCheck = { source };
  async function playable(clip: Recording, word: string) {
    if (decode) {
      try { await decode(clip.audio); } catch { return false; }
    }
    result.recorded = word; result.accent = clip.accent;
    result.decoded = !!decode;
    return true;
  }
  if (source.kind === "folder") {
    if ((await IOUtils.stat(source.audio)).type !== "directory") throw new DictionaryError("missing");
    const children: string[] = await IOUtils.getChildren(source.audio);
    const index = singleIndex(children);
    if (index) {
      const audio = companion(index, children);
      if (!audio && children.some(p => /\.mdd$/iu.test(p))) throw new DictionaryError("multiple");
      const detected = { kind: "mdict" as const, index, audio, accent: source.accent };
      if (!usableDictionary(detected)) throw new DictionaryError("unreadable");
      return await testLibrary(detected, decode);
    }
    const names = new Set<string>();
    for (const lang of [source.accent, "", source.accent === "us" ? "uk" : "us"]) {
      const dir = lang && PathUtils.join(source.audio, lang);
      if (dir && !children.includes(dir)) continue;
      const files: string[] = dir ? await IOUtils.getChildren(dir) : children;
      for (const path of files) {
        const name = path.split(/[\\/]/u).at(-1)!;
        if (!supported.test(name)) continue;
        const word = name.replace(supported, "");
        if (wordPattern.test(word) && word.length <= 80) names.add(word);
        if (names.size >= 8) break;
      }
      for (const word of names) {
        const clip = await folderLookup(source.audio, word, source.accent);
        if (clip && await playable(clip, word)) return result;
      }
      if (names.size >= 8) break;
    }
    throw new DictionaryError(names.size ? "invalidAudio" : "empty");
  }
  // Always re-open files for an explicit recheck, even if playback has a
  // warm index. A missing or replaced archive must not report stale success.
  const { index, archive } = await openIndex(source, true);
  for (const word of ["water", "book", "test", "run", "hello", "example", "time", "study"]) {
    if (!result.entry && await readEntry(index, word)) result.entry = word;
    if (archive && !result.recorded) {
      const clip = await lookupEntry(index, archive, word, source.accent);
      if (clip) await playable(clip, word);
    }
    if (result.entry && (!archive || result.recorded)) break;
  }
  return result;
}
export async function checkDictionary(source: PronunciationDictionary, decode?: Decoder): Promise<LibraryCheck> {
  if (!usableDictionary(source)) throw new DictionaryError("unreadable");
  return await within(testLibrary(source, decode), 10_000);
}

export type LookupResult = { state: "found"; entry: DictionaryEntry; resources: Resources; name: string } | { state: "missing" | "unavailable" | "recordings" };
export async function lookupDefinition(source: PronunciationDictionary, word: string): Promise<LookupResult> {
  if (!usableDictionary(source)) return { state: "unavailable" };
  if (word.length > 95 || !/^[\p{L}\p{N}][\p{L}\p{N} ,.'’‘!?()-]*$/u.test(word)) return { state: "missing" };
  const state = getSession(source);
  try {
    const resolved = await within(resolveLibrary(state, source), 2500);
    if (state !== session) return { state: "unavailable" };
    if (resolved.kind === "folder") return { state: "recordings" };
    if (state.retryAt > Date.now() && !state.opened) return { state: "unavailable" };
    let job = state.entries.get(word);
    if (!job) {
      if (state.entries.size >= 3) return { state: "unavailable" };
      job = within(getIndex(state, resolved).then(({ index }) => readEntry(index, word)), 2500)
        .finally(() => state.entries.delete(word));
      state.entries.set(word, job);
    }
    const entry = await job;
    if (state !== session) return { state: "unavailable" };
    if (!entry) return { state: "missing" };
    const { resources: load } = await getIndex(state, resolved);
    const resources = await within(entryResources(entry, load), 1500).catch(() => ({
      css: [], flags: [], images: new Map<string, string>(), logo: []
    }));
    const name = resolved.index.split(/[\\/]/u).at(-1)!.replace(/\.mdx$/iu, "");
    return state === session ? { state: "found", entry, resources, name } : { state: "unavailable" };
  } catch { return { state: "unavailable" }; }
}

// An explicit IPA click can select the recording of a particular sense or
// a linked entry. Only accept internal audio keys, never filenames or URLs.
export async function entryRecording(source: PronunciationDictionary, key: string): Promise<Recording | undefined> {
  if (!usableDictionary(source) || !source.audio || !key || key !== assetName(key) || !supported.test(key)) return;
  const state = getSession(source);
  if (state.retryAt > Date.now()) return;
  const id = "entry:" + key;
  let job = state.jobs.get(id);
  if (!job) {
    if (state.jobs.size >= 3) return;
    job = within((async () => {
      const library = await resolveLibrary(state, source);
      if (state !== session || library.kind !== "mdict" || !library.audio) return;
      const { archive } = await getIndex(state, library);
      if (state !== session || !archive) return;
      const bytes = (await archive.locateBytes(key)).data;
      if (bytes) return recording(bytes, recordingAccent(key));
    })(), 1500).catch(() => undefined).finally(() => state.jobs.delete(id));
    state.jobs.set(id, job);
  }
  const value = await job;
  return state === session ? value : undefined;
}

export function lookupRecording(source: PronunciationDictionary | undefined, word: string, language: string,
  expanded = true): Promise<Recording | undefined> {
  if (!usableDictionary(source) || language !== "en" || word.length > 80 || !wordPattern.test(word)) return Promise.resolve(undefined);
  const state = getSession(source);
  if (state.retryAt > Date.now()) return Promise.resolve(undefined);
  const id = (expanded ? "forms:" : "exact:") + word;
  let job = state.jobs.get(id);
  if (!job) {
    if (state.jobs.size >= 3) return Promise.resolve(undefined);
    job = within((async () => {
      const library = await resolveLibrary(state, source);
      if (state !== session) return;
      if (library.kind === "folder") return await folderLookup(library.audio, word, library.accent, expanded);
      if (!library.audio) return;
      const { index, archive } = await getIndex(state, library);
      if (state !== session || !archive) return;
      return await lookupEntry(index, archive, word, library.accent, expanded);
    })(), 1100).catch(() => {
      state.retryAt = Date.now() + 10_000; return undefined;
    }).finally(() => { state.jobs.delete(id); });
    state.jobs.set(id, job);
  }
  return job.then(value => state === session ? value : undefined);
}
