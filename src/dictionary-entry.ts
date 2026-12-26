// SPDX-License-Identifier: AGPL-3.0-only
import { parseDocument } from "htmlparser2";

type Node = ReturnType<typeof parseDocument>["children"][number];
export type Part = string | {
  tag: string; attrs: Record<string, string>; children: Part[];
  image?: string; link?: string; sound?: string;
};
export interface DictionaryEntry {
  key: string;
  body: Part[];
  text: string;
  sheets: ({ file: string } | { css: string })[];
  longman: boolean;
  switches: boolean;
  config: boolean;
}

const tags = new Set(("a abbr address article aside b bdi bdo big blockquote br caption center cite code col colgroup dd del details dfn div dl dt " +
  "em figcaption figure font h1 h2 h3 h4 h5 h6 header hr i img ins kbd label li main mark ol p pre q rp rt ruby s samp section small span strike " +
  "strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr").split(" "));
const drop = new Set(("base button embed form frame frameset iframe input math meta noscript object option picture script select source svg template " +
  "textarea title video audio canvas xmp portal").split(" "));
const block = new Set("br div p li tr dt dd hr h1 h2 h3 h4 h5 h6".split(" "));
const dataImage = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/iu;
const imagePath = /\.(?:png|jpe?g|gif|webp|avif)$/iu;

// Local sidecars are resolved against the selected MDX directory only. A
// dictionary may also use virtual subdirectories inside its own MDD archive.
export function assetName(value: string): string | undefined {
  if (!value || value.length > 300) return;
  let name: string;
  try { name = decodeURIComponent(value.trim()).replace(/\\/gu, "/").replace(/^\.\//u, ""); } catch { return; }
  if (!/^[\p{L}\p{N} _@()+.,/-]+$/u.test(name)) return;
  if (name.split("/").some(p => !p.trim() || p.trim() !== p || p.startsWith(".") || p.endsWith(".") ||
    /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(p))) return;
  return name;
}

export function soundKey(href: string) {
  if (!/^sound:\/\//iu.test(href)) return;
  const key = assetName(href.replace(/^sound:\/+[\\/]*/iu, ""));
  if (key && /\.(?:mp3|ogg|wav|m4a)$/iu.test(key)) return key;
}

export function recordingAccent(key: string) {
  const path = key.toLowerCase();
  return /(?:^|[\/_-])(?:ameprons|ame|us|usa|am|american)(?:[\/_.-]|$)/u.test(path) ? "us" as const
    : /(?:^|[\/_-])(?:breprons|bre|uk|gb|br|british)(?:[\/_.-]|$)/u.test(path) ? "uk" as const : undefined;
}

function localLink(href: string) {
  if (!href || href.length > 400) return;
  let name: string;
  try { name = decodeURIComponent(href.replace(/^entry:\/\//iu, "")); } catch { return; }
  if (/^#[\w.-]{1,128}$/u.test(name)) return name;
  if (/^entry:\/\//iu.test(href) && /^[\p{L}\p{N}][\p{L}\p{N} ,.'’!?()-]{0,94}(?:#[\w.-]{1,128})?$/u.test(name)) return name;
}

function inlineStyle(value: string) {
  // Plain declarations only. In particular no CSS functions, escapes,
  // imports, resource loads or markup from a style attribute.
  return value.slice(0, 2000).split(";").filter(decl =>
    /^\s*[a-z-]+\s*:\s*[-\w.,%#\s!]+$/iu.test(decl)).join(";");
}

/** Parse as data, never as part of the reader DOM. Keep the dictionary's
 * classes, hierarchy and typography. Give links local actions, never URLs. */
export function parseDictionaryEntry(html: string, key: string): DictionaryEntry | undefined {
  if (html.length > 2 * 1024 * 1024 || !html.trim()) return;
  // Bound tree allocation before parsing unusually dense markup.
  let markup = 0;
  for (let i = 0; i < html.length; i++) if (html.charCodeAt(i) === 60 && ++markup > 55000) return;
  const entry: DictionaryEntry = { key, body: [], text: "", longman: false, config: false, switches: false, sheets: [] };
  const plain: string[] = [];
  let count = 0, images = 0;
  function walk(nodes: Node[], target: Part[], depth: number) {
    if (depth > 72) return;
    for (const n of nodes) {
      if (++count > 40000) return;
      if (n.type === "text") {
        const value = n.data.replace(/\0/gu, "");
        if (value) { target.push(value); plain.push(value); }
        continue;
      }
      if (n.type !== "tag" && n.type !== "style" && n.type !== "script") continue;
      const { name, attribs: a } = n;
      if (name === "script") {
        if (/^(?:\.\/)?LM5Switch\.js$/iu.test(a.src)) entry.switches = true;
        if (/^(?:\.\/)?LM5pp_config\.ini$/iu.test(a.src)) entry.config = true;
        continue;
      }
      if (name === "link") {
        const file = assetName(a.href);
        if (file && /\.css$/iu.test(file) && entry.sheets.length < 8) entry.sheets.push({ file });
        continue;
      }
      if (name === "style") {
        const css = n.children.map(c => c.type === "text" ? c.data : "").join("");
        if (css.length < 256_000 && entry.sheets.length < 8) entry.sheets.push({ css });
        continue;
      }
      if (drop.has(name)) continue;
      if (!tags.has(name)) { walk(n.children, target, depth + 1); continue; }
      const classes = a.class?.split(/\s+/u);
      if (classes?.includes("lm5ppbody")) entry.longman = true;
      if (classes?.includes("lm5pp_popup")) continue; // application menu, not lexical content
      const part: Exclude<Part, string> = { tag: name, attrs: {}, children: [] };
      for (const attr of ["class", "id", "title", "alt", "lang", "dir", "colspan", "rowspan", "color", "face", "size"]) {
        if (a[attr]) part.attrs[attr] = a[attr].slice(0, 512);
      }
      if (a.style) part.attrs.style = inlineStyle(a.style);
      if (name === "a") {
        part.link = localLink(a.href);
        if (classes?.includes("PronCodes") || classes?.includes("speaker")) part.sound = soundKey(a.href);
      }
      if (name === "img") {
        if (++images > 24) continue;
        if (a.src?.length <= 524288 && dataImage.test(a.src)) part.image = a.src;
        else if (imagePath.test(a.src)) part.image = assetName(a.src);
        if (!part.image && !part.attrs.alt) continue;
      }
      if (block.has(name)) plain.push("\n");
      target.push(part);
      walk(n.children, part.children, depth + 1);
      if (block.has(name)) plain.push("\n");
    }
  }
  walk(parseDocument(html).children, entry.body, 0);
  entry.text = plain.join("").replace(/[ \t\u00a0]+/gu, " ").replace(/ *\n\s*/gu, "\n").trim();
  if (entry.text) return entry;
}

// Use the same inert sound links as a click on the IPA. The filename can
// be a numeric ID or even a homophone, so associate it with its own head,
// never a nearby example, cross-reference, or another word on the page.
export function headwordRecordings(html: string, word: string): string[] {
  const entry = parseDictionaryEntry(html, word);
  if (!entry) return [];
  const keys = new Set<string>();
  const has = (part: Exclude<Part, string>, name: string) => part.attrs.class?.split(/\s+/u).includes(name);
  const text = (part: Part): string => typeof part === "string" ? part
    : has(part, "HYP") || has(part, "HYPHENATION") || has(part, "HOMNUM") ? "" : part.children.map(text).join("");
  const normalize = (s: string) => s.trim().toLowerCase().replace(/[’‘]/gu, "'").replace(/[·\u00ad]/gu, "");
  function scan(parts: Part[]) {
    for (const part of parts) {
      if (typeof part === "string") continue;
      if (keys.size >= 24) return;
      if (has(part, "Head")) {
        const children = part.children.filter((p): p is Exclude<Part, string> => typeof p !== "string");
        const label = children.find(p => has(p, "HWD"));
        if (label && normalize(text(label)) === word) {
          for (const child of children) {
            if (child.sound && (has(child, "PronCodes") || has(child, "speaker"))) keys.add(child.sound);
          }
        }
      }
      if (part.sound && has(part, "speaker")) {
        const title = part.attrs.title?.match(/^Play (?:American|British) pronunciation of (.+)$/iu);
        if (title && normalize(title[1]) === word) keys.add(part.sound);
      }
      scan(part.children);
    }
  }
  scan(entry.body);
  return [...keys].filter(key => !/(?:^|\/)(?:[a-z]*examples?|exas?|exaprons|sentences?|phrases?|collocations?)(?:\/|$)/iu.test(key));
}

export function listsDerivative(html: string, forms: string[]): boolean {
  if (!html.includes("DERIV")) return false;
  const entry = parseDictionaryEntry(html, forms[0]);
  const includes = (part: Part): boolean => {
    if (typeof part === "string") return false;
    if (part.attrs.class?.split(/\s+/u).includes("DERIV")) {
      const name = part.children.filter(p => typeof p === "string").join("").trim().toLowerCase();
      return forms.includes(name.replace(/[·\u00ad]/gu, ""));
    }
    return part.children.some(includes);
  };
  return !!entry?.body.some(includes);
}
