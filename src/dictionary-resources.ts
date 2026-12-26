// SPDX-License-Identifier: AGPL-3.0-only
import { parseDocument } from "htmlparser2";
import { assetName, type DictionaryEntry, type Part } from "./dictionary-entry";

type Archive = { locateBytes(path: string): { data: Uint8Array | null } | Promise<{ data: Uint8Array | null }> };
export type AssetLoader = (name: string) => Promise<Uint8Array | undefined>;
export type Logo = { path: string; group: "ldoce_logo" | "ldoce_title" }[];
export interface Resources {
  css: string[];
  images: Map<string, string>;
  logo: Logo;
  flags: string[];
}
const fileTypes: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  woff2: "font/woff2", woff: "font/woff", ttf: "font/ttf", otf: "font/otf"
};
const max = 1024 * 1024;
function allowed(name: string) {
  return name === assetName(name) && (/\.(?:css|jpe?g|png|gif|webp|avif|woff2?|ttf|otf)$/iu.test(name)
    || /^(?:LM5Switch\.js|LM5pp_config\.ini)$/iu.test(name));
}

// A loose sidecar overrides the archived copy. Only immediate siblings of
// the MDX may be read from disk. Nested paths are keys inside the MDD only.
export function localResources(index: string, archive?: Archive): AssetLoader {
  const pending = new Map<string, ReturnType<AssetLoader>>();
  let size = 0;
  const read: AssetLoader = async name => {
    if (!name.includes("/")) {
      try {
        const path = PathUtils.join(PathUtils.parent(index), name);
        const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
        file.initWithPath(path);
        if (file.exists() && !file.isSymlink() && file.isFile() && file.fileSize <= max) {
          const value = await IOUtils.read(path, { maxBytes: max + 1 });
          if (value.length && value.length <= max) return value;
        }
      } catch { /* Try an internal resource with the same name. */ }
    }
    const bytes = (await archive?.locateBytes(name))?.data;
    if (bytes?.length && bytes.length <= max) return bytes;
  };
  return async name => {
    if (!allowed(name)) return;
    const previous = pending.get(name);
    if (previous) return previous;
    const request = read(name).catch(() => undefined).then(bytes => {
      if (!bytes || size + bytes.length > 4 * max) pending.delete(name);
      else size += bytes.length;
      return bytes;
    });
    if (pending.size < 48 && size < 4 * max) pending.set(name, request);
    return request;
  };
}

function data(name: string, bytes: Uint8Array) {
  const extension = name.split(".").at(-1)!.toLowerCase();
  if (!Object.hasOwn(fileTypes, extension)) return;
  const type = fileTypes[extension];
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return "data:" + type + ";base64," + btoa(binary);
}

const embedded = /^data:(?:image\/(?:png|gif|jpe?g|avif|webp)|(?:application|font)\/(?:truetype|ttf|woff2?|otf|font-woff2?))(?:;charset=utf-8)?;base64,[\w+/=\s]+$/iu;

// The isolated document also has a default-deny CSP. Resolve resources
// here so a file path or an external URL never becomes a working link.
export async function localCSS(input: string, resolve: (path: string) => Promise<string | undefined>) {
  const css = input.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/@(?:import|charset|namespace)\b[^;]*(?:;|$)/giu, "");
  if (css.includes("\\") || /image-set\s*\(|-moz-binding|behavior\s*:|expression\s*\(/iu.test(css)) {
    // Icon fonts and generated whitespace use simple CSS escapes in content.
    const stripped = css.replace(/content\s*:\s*(["'])[^"'\n]*\1\s*;?/giu, "");
    if (/image-set\s*\(|-moz-binding|behavior\s*:|expression\s*\(|\\/iu.test(stripped)) return "";
  }
  const chunks: (string | Promise<string>)[] = [];
  let offset = 0;
  for (const match of css.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^()'"]*))\s*\)/giu)) {
    if (chunks.length > 256) return "";
    chunks.push(css.slice(offset, match.index));
    offset = match.index + match[0].length;
    const value = (match[1] ?? match[2] ?? match[3]).trim();
    if (embedded.test(value)) chunks.push('url("' + value + '")');
    else {
      const key = assetName(value);
      chunks.push(key && allowed(key) ? resolve(key).then(uri => uri ? 'url("' + uri + '")' : "none") : "none");
    }
  }
  chunks.push(css.slice(offset));
  // An icon or font can be referenced many times. Bound the expanded sheet
  // before joining even when all URLs refer to the same tiny set of files.
  const expanded = await Promise.all(chunks);
  if (expanded.reduce((n, chunk) => n + chunk.length, 0) > 8 * max) return "";
  const result = expanded.join("");
  if (/url\s*\(/iu.test(result.replace(/url\("data:[^"]+"\)/giu, ""))) return "";
  return result;
}

// Some LDOCE editions store the logo in a constant inside a switch
// script. Read only path coordinates. Never evaluate dictionary code.
export function logoPaths(script: string): Logo {
  const svg = /\b(?:var|let|const)\s+svg_logo\s*=\s*'(<svg [^'\n]{1,48000}<\/svg>)'/u.exec(script)?.[1];
  if (!svg) return [];
  const paths: Logo = [];
  function visit(nodes: ReturnType<typeof parseDocument>["children"], depth: number, group: Logo[number]["group"]) {
    if (depth > 6) return;
    for (const node of nodes) {
      if (node.type !== "tag" || paths.length > 50) continue;
      if (node.name === "path" && /^[mMlLhHvVcCsSqQtTaAzZ\d +,.\-]+$/u.test(node.attribs.d)) paths.push({ group, path: node.attribs.d });
      if (node.name === "g" || node.name === "svg") visit(node.children, depth + 1, node.attribs.id === "ldoce_title" ? "ldoce_title" : group);
    }
  }
  visit(parseDocument(svg, { xmlMode: true }).children, 0, "ldoce_logo");
  return paths;
}

export async function entryResources(entry: DictionaryEntry, load: AssetLoader): Promise<Resources> {
  const read = new Map<string, Promise<Uint8Array | undefined>>();
  let total = 0;
  const get: AssetLoader = file => {
    const last = read.get(file);
    if (last) return last;
    if (!allowed(file) || read.size >= 40) return Promise.resolve(undefined);
    const result = load(file).catch(() => undefined).then(bytes => {
      if (!bytes || bytes.length > max || total + bytes.length > 4 * max) return;
      total += bytes.length; return bytes;
    });
    read.set(file, result); return result;
  };
  const text = async (file: string) => new TextDecoder().decode(await get(file));
  const encoded = new Map<string, Promise<string | undefined>>();
  const resolve = async (file: string) => {
    if (!allowed(file) || !Object.hasOwn(fileTypes, file.split(".").at(-1)!.toLowerCase())) return;
    if (!encoded.has(file)) encoded.set(file, get(file).then(bytes => bytes && data(file, bytes)));
    return encoded.get(file);
  };
  const images = new Map<string, string>(), sources = new Set<string>();
  const visit = (node: Part) => {
    if (typeof node === "string") return;
    if (node.image && !node.image.startsWith("data:")) sources.add(node.image);
    node.children.forEach(visit);
  };
  entry.body.forEach(visit);
  const [css, script, ini] = await Promise.all([
    Promise.all(entry.sheets.map(async sheet => {
      const content = "css" in sheet ? sheet.css : await text(sheet.file);
      const dir = "file" in sheet ? sheet.file.slice(0, sheet.file.lastIndexOf("/") + 1) : "";
      return await localCSS(content, name => resolve(dir + name));
    })),
    entry.longman && entry.switches ? text("LM5Switch.js") : "",
    entry.longman && entry.config ? text("LM5pp_config.ini") : "",
    ...[...sources].map(async name => { const url = await resolve(name); if (url) images.set(name, url); })
  ]);
  const flags = [];
  if (/^\s*ini_colorExample\s*=\s*1\b/mu.test(ini)) flags.push("Example_blue");
  if (/^\s*ini_wordfamily_hide\s*=\s*1\b/mu.test(ini)) flags.push("Wordfamily_disable");
  if (/^\s*ini_etymology_hide\s*=\s*1\b/mu.test(ini)) flags.push("Etymology_disable");
  return { css: css.filter(Boolean), images, flags, logo: logoPaths(script) };
}
