// SPDX-License-Identifier: AGPL-3.0-only
import { lookupDefinition, type LookupResult } from "./dictionary";
import { recordingAccent, type Part } from "./dictionary-entry";
import type { Logo } from "./dictionary-resources";
import type { PronunciationDictionary } from "./types";
import { entryStyles } from "./dictionary-style";
import { html } from "./ui";

type Found = Extract<LookupResult, { state: "found" }>;
const ns = "http://www.w3.org/1999/xhtml";
const svgNS = "http://www.w3.org/2000/svg";

function logo(doc: Document, paths: Logo) {
  if (!paths.length) return;
  for (const container of doc.querySelectorAll("#lm5ppMenu_logo")) {
    const svg = doc.createElementNS(svgNS, "svg");
    svg.id = "longman_logo"; svg.setAttribute("viewBox", "0 0 280 60");
    svg.setAttribute("aria-label", "Longman"); svg.setAttribute("role", "img");
    for (const id of ["ldoce_logo", "ldoce_title"]) {
      const g = doc.createElementNS(svgNS, "g"); g.id = id;
      for (const path of paths.filter(p => p.group === id)) {
        const d = doc.createElementNS(svgNS, "path"); d.setAttribute("d", path.path); g.append(d);
      }
      svg.append(g);
    }
    container.replaceChildren(svg);
  }
}

function action(node: Element, run: () => void, role = "button") {
  node.setAttribute("role", role); node.setAttribute("tabindex", "0");
  node.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); run(); });
  node.addEventListener("keydown", event => {
    const key = (event as KeyboardEvent).key;
    if (key === "Enter" || key === " ") { event.preventDefault(); event.stopPropagation(); run(); }
  });
}

function interactions(doc: Document, resized: () => void) {
  const fold = (node: Element, opened: boolean, toggle: (open: boolean) => void) => {
    node.setAttribute("aria-expanded", String(opened));
    action(node, () => {
      opened = !opened; toggle(opened);
      node.setAttribute("aria-expanded", String(opened));
      node.classList.toggle("foldsign_fold", !opened); resized();
    });
  };
  for (const node of doc.querySelectorAll(".wordfams .LDOCE5pp_sensefold")) {
    const content = node.parentElement?.querySelector(".LDOCE_word_family");
    if (content) fold(node, false, open => content.classList.toggle("echo-open", open));
  }
  for (const node of doc.querySelectorAll(".Sense > .LDOCE5pp_sensefold")) {
    const sense = node.parentElement!;
    fold(node, true, open => sense.classList.toggle("echo-folded", !open));
  }
  for (const node of doc.querySelectorAll(".lm5ppBoxHead")) {
    const box = node.closest(".lm5ppBox");
    if (box) fold(node, !box.classList.contains("BoxHide"), open => box.classList.toggle("BoxHide", !open));
  }
  for (const node of doc.querySelectorAll(".corpusegg")) {
    const examples = node.closest(".dictionary")?.querySelectorAll(".asset.corpus,.assetlink.corpus");
    if (!examples?.length) { node.remove(); continue; }
    node.setAttribute("aria-label", "Corpus");
    fold(node, false, open => {
      for (const part of examples) part.classList.toggle("echo-open", open);
      if (open) examples[0].scrollIntoView({ block: "nearest" });
    });
  }
  for (const head of doc.querySelectorAll(".HWD:has(.HYP)")) action(head, () => { head.classList.toggle("echo-open"); resized(); });
  for (const cn of doc.querySelectorAll(".cn_txt")) {
    if ((cn.textContent?.trim().length || 0) <= 6) cn.classList.add("echo-short");
  }
  for (const line of doc.querySelectorAll(".LDOCE_switch_lang")) {
    const cn = line.querySelector(".cn_txt") || (line.classList.contains("switch_siblings") && line.nextElementSibling?.querySelector(".cn_txt"));
    if (!cn) continue;
    line.addEventListener("click", () => {
      if (doc.getSelection()?.toString()) return;
      const show = doc.defaultView!.getComputedStyle(cn).display === "none";
      cn.classList.toggle("echo-show", show); cn.classList.toggle("echo-hide", !show); resized();
    });
  }
}

type AudioChoice = { play(key: string): void; accent: "us" | "uk"; en: boolean };

function enablePhonetics(doc: Document, sounds: Map<Element, string>, audio: AudioChoice) {
  for (const node of doc.querySelectorAll(".Head > a.PronCodes")) {
    const related = [node, ...node.parentElement!.querySelectorAll(":scope > a.speaker")];
    const keys = [...new Set(related.map(item => sounds.get(item)).filter((k): k is string => !!k))];
    if (!keys.length) continue;
    keys.sort((a, b) => Number(recordingAccent(b) === audio.accent) - Number(recordingAccent(a) === audio.accent));
    let next = 0;
    const hint = () => {
      const accent = recordingAccent(keys[next]);
      const label = accent === "us" ? ["美音", "American"] : accent === "uk" ? ["英音", "British"] : ["录音", "recording"];
      node.setAttribute("title", audio.en ? "Play " + label[1] : "播放" + label[0]);
    };
    hint();
    action(node, () => {
      audio.play(keys[next]); next = (next + 1) % keys.length; hint();
    });
  }
}

function enablePictures(doc: Document, en: boolean) {
  let enlarged: HTMLElement | undefined;
  for (const image of doc.querySelectorAll<HTMLImageElement>("img.ldoce-show-image[src]")) {
    const name = image.alt || (en ? "Enlarge illustration" : "放大插图");
    image.setAttribute("aria-label", name);
    action(image, () => {
      if (enlarged) return;
      const veil = doc.createElementNS(ns, "div");
      veil.className = "echo-picture"; veil.setAttribute("aria-label", en ? "Close illustration" : "收起插图");
      const big = doc.createElementNS(ns, "img"); big.setAttribute("src", image.getAttribute("src")!);
      big.setAttribute("alt", name); veil.append(big);
      const dismiss = () => { veil.remove(); enlarged = undefined; image.focus({ preventScroll: true }); };
      action(veil, dismiss); doc.body.append(veil); enlarged = veil; veil.focus({ preventScroll: true });
    });
  }
  return () => { if (!enlarged) return false; enlarged.click(); return true; };
}

function render(frame: HTMLIFrameElement, found: Found, follow: (key: string) => void,
  resized: () => void, close: () => void, en: boolean, audio?: AudioChoice, wordKey?: (event: KeyboardEvent) => void) {
  // Use the initial blank document, not a srcdoc navigation into a privileged
  // reader. Refuse to mount unless Gecko gave this frame a unique principal.
  const doc = Cu.unwaiveXrays(frame).contentDocument as Document & { nodePrincipal?: { isNullPrincipal?: boolean } };
  if (!doc?.nodePrincipal?.isNullPrincipal || !doc.body || frame.getAttribute("sandbox") !== "") throw new Error("Isolation unavailable");
  if (!doc.head.querySelector("meta[http-equiv='Content-Security-Policy']")) {
    const policy = doc.createElementNS(ns, "meta");
    policy.setAttribute("http-equiv", "Content-Security-Policy");
    policy.setAttribute("content", "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:");
    doc.head.append(policy);
  }
  const { entry, resources } = found;
  const sounds = new Map<Element, string>();
  function build(part: Part): Node {
    if (typeof part === "string") return doc.createTextNode(part);
    const el = doc.createElementNS(ns, part.tag);
    for (const [key, value] of Object.entries(part.attrs)) el.setAttribute(key, value);
    if (audio && part.sound) sounds.set(el, part.sound);
    if (part.image) {
      const source = part.image.startsWith("data:") ? part.image : resources.images.get(part.image);
      if (source) { el.addEventListener("load", resized); el.setAttribute("src", source); }
    }
    if (part.link) {
      const link = part.link;
      action(el, () => link.startsWith("#") ? doc.getElementById(link.slice(1))?.scrollIntoView() : follow(link), "link");
    }
    for (const child of part.children) el.appendChild(build(child));
    return el;
  }
  // Keep the sandbox and unchanged sheets (including embedded fonts) alive.
  // An entry may supply its own CSS, so replace changed sheets and drop extras.
  const styles = [...doc.head.querySelectorAll("style")], sheets = entryStyles(resources.css, entry.longman);
  sheets.forEach((css, i) => {
    const style = styles[i] || doc.createElementNS(ns, "style");
    if (style.textContent !== css) style.textContent = css;
    if (!styles[i]) doc.head.append(style);
  });
  for (const style of styles.slice(sheets.length)) style.remove();
  const content = doc.createDocumentFragment();
  for (const part of entry.body) content.appendChild(build(part));
  doc.body.replaceChildren(content);
  doc.scrollingElement?.scrollTo(0, 0);
  let closePicture: (() => boolean) | undefined;
  if (entry.longman) {
    for (const body of doc.querySelectorAll(".lm5ppbody")) body.classList.add("desktop", "windowsnt", "eudicnt", ...resources.flags);
    for (const menu of doc.querySelectorAll(".lm5ppMenu")) menu.classList.add("online");
    logo(doc, resources.logo); interactions(doc, resized);
    if (audio) enablePhonetics(doc, sounds, audio);
    closePicture = enablePictures(doc, en);
  }
  const keydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") { event.preventDefault(); if (!closePicture?.()) close(); }
    else if (event.isTrusted) wordKey?.(event);
  };
  doc.addEventListener("keydown", keydown);
  doc.addEventListener("toggle", resized, true);
  return { doc, unbind: () => {
    doc.removeEventListener("keydown", keydown);
    doc.removeEventListener("toggle", resized, true);
  } };
}

export class DictionaryView {
  readonly root: HTMLElement;
  readonly toolbar: HTMLElement;
  private frame?: HTMLIFrameElement;
  private doc?: Document;
  private message: HTMLElement;
  private title: HTMLButtonElement;
  private back: HTMLButtonElement;
  private chinese: HTMLButtonElement;
  private revision = 0;
  private history: string[] = [];
  private current = "";
  private disposed = false;
  private resize?: ResizeObserver;
  private unbind?: () => void;
  private fallback = "";
  private retainedHeight = 0;
  constructor(parent: HTMLElement, before: HTMLElement, private library: PronunciationDictionary, word: string, initial: Found,
    private close: () => void, private en: boolean, private play?: (key: string) => void,
    private wordKey?: (event: KeyboardEvent) => void) {
    const doc = parent.ownerDocument;
    this.root = html(doc, "div"); this.root.className = "l4r-word-dictionary";
    const tools = this.toolbar = html(doc, "div"); tools.className = "l4r-word-tools";
    const button = (caption: string, title: string, run: () => void) => {
      const b = html(doc, "button"); b.type = "button"; b.textContent = caption;
      b.title = title; b.addEventListener("click", run); tools.append(b); return b;
    };
    this.title = button(initial.name, en ? "Expand or collapse entry" : "展开或收起词条", () => {
      const open = this.title.getAttribute("aria-expanded") !== "true";
      this.title.setAttribute("aria-expanded", String(open));
      this.root.classList.toggle("l4r-collapsed", !open);
      tools.classList.toggle("l4r-collapsed", !open);
    });
    this.title.setAttribute("aria-expanded", "true");
    this.back = button(en ? "Back" : "返回", en ? "Previous entry" : "上一个词条", () => {
      const last = this.history.at(-1);
      if (last) void this.follow(last, true);
    });
    this.chinese = button("中文", en ? "Toggle Chinese definitions" : "显示或隐藏中文释义", () => {
      const doc = this.doc;
      if (!doc) return;
      const show = !doc.querySelector(".cn_txt")?.getBoundingClientRect().height;
      for (const el of doc.querySelectorAll(".cn_txt")) el.classList.remove("echo-show", "echo-hide");
      doc.body.dataset.chinese = show ? "on" : "off";
      this.chinese.setAttribute("aria-pressed", String(show)); this.measure();
    });
    this.message = html(doc, "div"); this.message.className = "l4r-word-message"; this.message.setAttribute("role", "status");
    this.root.append(this.message); parent.insertBefore(this.root, before);
    this.show(word, initial);
  }
  private measure = () => {
    if (!this.frame || !this.doc || this.disposed) return;
    const height = Math.max(this.retainedHeight, Math.ceil(this.doc.body.getBoundingClientRect().height));
    if (height && this.frame.style.height !== height + "px") {
      this.frame.style.height = height + "px";
    }
  };
  cancelLookup() { this.revision++; }
  pending(word: string) {
    this.cancelLookup();
    // Keep the last entry visibly labelled while the disk read is in flight.
    // It cannot accept actions or contribute to the new selection's copy.
    // Keep the height already shown while stepping from a large entry to
    // a short definition. The iframe is still capped by the viewport CSS.
    this.retainedHeight = Math.min(500, Number.parseFloat(this.frame?.style.height || "") || 0);
    this.root.inert = this.toolbar.inert = true;
    this.title.textContent = this.current.split("#")[0] + " → " + word + "…";
  }
  replace(word: string, result: Found, play?: (key: string) => void) {
    this.root.inert = this.toolbar.inert = false;
    this.history = []; this.play = play;
    this.show(word, result);
  }
  private async follow(key: string, back = false) {
    const revision = ++this.revision;
    const result = await lookupDefinition(this.library, key.split("#")[0]);
    // A broken cross-reference should leave the current entry and history intact.
    if (this.disposed || revision !== this.revision || result.state !== "found") return;
    if (back) this.history.pop();
    else {
      if (this.history.length >= 24) this.history.shift();
      this.history.push(this.current);
    }
    this.show(key, result);
  }
  private show(key: string, result: Found) {
    const [word, anchor] = key.split("#");
    this.current = key; this.back.hidden = !this.history.length; this.chinese.hidden = true;
    this.disconnect();
    this.root.dataset.state = "found";
    this.title.textContent = result.entry.key.toLowerCase() === word.toLowerCase()
      ? result.name : result.name + " · " + word;
    if (!this.frame) {
      const frame = this.frame = html(this.root.ownerDocument, "iframe");
      frame.setAttribute("sandbox", ""); frame.setAttribute("referrerpolicy", "no-referrer");
      this.root.append(frame);
    }
    this.frame.setAttribute("title", result.entry.key);
    try {
      const { doc, unbind } = render(this.frame, result, link => void this.follow(link),
        this.measure, this.close, this.en, this.play && { play: this.play, accent: this.library.accent, en: this.en }, this.wordKey);
      this.doc = doc; this.unbind = unbind;
      this.message.hidden = true;
      const cn = result.entry.longman && doc.querySelector(".cn_txt");
      this.chinese.hidden = !cn;
      if (cn) {
        const reflect = () => {
          if (this.unbind === unbind) this.chinese.setAttribute("aria-pressed", String(!!cn.getBoundingClientRect().height));
        };
        reflect(); this.root.ownerDocument.defaultView?.requestAnimationFrame(reflect);
      }
      const Observer = (doc.defaultView as any).ResizeObserver;
      if (Observer) {
        try {
          const observer: ResizeObserver = new Observer(this.measure);
          observer.observe(doc.body); this.resize = observer;
        } catch { /* The initial measure and interaction callbacks still work across realms. */ }
      }
      this.measure();
      if (anchor) doc.getElementById(anchor)?.scrollIntoView();
    } catch {
      this.clear(); this.chinese.hidden = true; this.message.hidden = false;
      this.root.dataset.state = "text";
      this.message.textContent = this.fallback = result.entry.text;
    }
  }
  copyText() { return this.root.inert ? "" : this.doc?.body.innerText || this.fallback; }
  selectedText() { return this.root.inert ? "" : this.doc?.getSelection()?.toString() || ""; }
  private disconnect() {
    this.resize?.disconnect(); this.resize = undefined;
    this.unbind?.(); this.unbind = undefined; this.doc = undefined; this.fallback = "";
  }
  private clear() {
    this.disconnect(); this.frame?.remove(); this.frame = undefined;
  }
  dispose() { this.disposed = true; this.revision++; this.clear(); this.toolbar.remove(); this.root.remove(); }
}
