// This entrypoint is only bundled into a fresh, isolated test profile.
import en from "../../addon/_locales/en/messages.json";
import zh from "../../addon/_locales/zh/messages.json";
import { getControllers, startup as startPlugin, shutdown as stopPlugin } from "../../src/main";
import { disposeSettingsCache, loadConfig, saveConfig } from "../../src/settings";
import { ZoteroAdapter } from "../../src/zotero-adapter";
import { realtimeSpeech } from "../../src/realtime";
import { defaultConfig, resolveVoice } from "../../src/profiles";
import { analyze, contextualWindow } from "../../src/translation";
import { alignTimings } from "../../src/fish";
import { HtmlAudioOutput } from "../../src/audio";
import { buildDocument } from "../../src/document";
import { Engine } from "../../src/engine";
import { analyzeSelection } from "../../src/selection-analysis";
import { SelectionPopup } from "../../src/selection-popup";
import type { SelectionAnalysis, SelectionAnalysisRequest } from "../../src/selection-analysis";
import type { SentenceInsight, SentenceRef, SpeechClip } from "../../src/types";
import { sentenceReplyCases, paragraphRoleCase } from "../fixtures/selection-replies";

async function until(test: () => boolean, label: string, timeout = 3000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!test() && Date.now() < deadline) await Zotero.Promise.delay(15);
  if (!test()) throw new Error(label);
}

async function waitForController(reader: any) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const controller = getControllers().find(c => c.reader.itemID === reader.itemID);
    if (controller) return controller;
    await Zotero.Promise.delay(25);
  }
  throw new Error("Reader toolbar did not mount after initialization");
}

// Firefox 153 moved trusted mouse synthesis from windowUtils to Window.
function mouseEvent(target: Window, type: string, x: number, y: number, clickCount = 1): void {
  const win = Cu.unwaiveXrays(target), utils = win.windowUtils;
  if (typeof win.synthesizeMouseEvent === "function") {
    win.synthesizeMouseEvent(type, x, y, { button: 0, clickCount, modifiers: 0,
      identifier: utils.DEFAULT_MOUSE_POINTER_ID, inputSource: win.MouseEvent.MOZ_SOURCE_MOUSE },
      { isDOMEventSynthesized: true, isWidgetEventSynthesized: false, isAsyncEnabled: false });
  } else utils.sendMouseEvent(type, x, y, 0, clickCount, 0);
}

function singlePointerClick(element: HTMLElement): void {
  element.scrollIntoView(Cu.cloneInto({ block: "nearest", inline: "nearest" }, element.ownerDocument.defaultView));
  const box = element.getBoundingClientRect(), win = Cu.unwaiveXrays(element.ownerDocument.defaultView);
  if (box.width <= 0 || box.height <= 0) throw new Error("Native click target is not visible");
  if (box.left + box.width / 2 < 0 || box.top + box.height / 2 < 0
    || box.left + box.width / 2 >= win.innerWidth || box.top + box.height / 2 >= win.innerHeight) throw new Error("Native click target is outside the window");
  mouseEvent(win, "mousedown", box.left + box.width / 2, box.top + box.height / 2);
  mouseEvent(win, "mouseup", box.left + box.width / 2, box.top + box.height / 2);
}

const clipboardErrors: string[] = [];
function clipboardText(): string {
  clipboardErrors.length = 0;
  for (const flavor of ["text/plain", "text/unicode"]) {
    try {
      const transfer = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
      transfer.init(null); transfer.addDataFlavor(flavor);
      Services.clipboard.getData(transfer, Ci.nsIClipboard.kGlobalClipboard, null);
      const value: any = {}; transfer.getTransferData(flavor, value, {});
      return value.value.QueryInterface(Ci.nsISupportsString).data;
    } catch (error) { clipboardErrors.push(String(error)); }
  }
  return "";
}

async function dragSourceSelection(adapter: ZoteroAdapter, sentences: SentenceRef[], tokenIds?: string[],
  releasePoint?: { x: number; y: number }): Promise<boolean> {
  const win = adapter.window as any;
  const rects = sentences.flatMap(sentence => adapter.screenRects(adapter.positions(sentence, tokenIds)));
  const first = rects[0], last = rects.at(-1);
  if (!first || !last) throw new Error("Native selection has no source rectangles");
  if (rects.some(rect => rect.top < 0 || rect.bottom >= win.innerHeight)) throw new Error("Native selection source is outside the viewport");
  adapter.view.clearSelection();
  const startX = first.left + 0.1, startY = (first.top + first.bottom) / 2;
  const endX = last.right + 0.3, endY = (last.top + last.bottom) / 2;
  mouseEvent(win, "mousedown", startX, startY);
  await Zotero.Promise.delay(20);
  mouseEvent(win, "mousemove", endX, endY);
  await Zotero.Promise.delay(20);
  if (releasePoint) {
    mouseEvent(win, "mousemove", releasePoint.x, releasePoint.y);
    await Zotero.Promise.delay(20);
  }
  let releasedOutsidePage = false;
  const released = (event: MouseEvent) => { releasedOutsidePage = !(event.target as Element | null)?.closest?.(".page"); };
  win.addEventListener("mouseup", released, true);
  try { mouseEvent(win, "mouseup", releasePoint?.x ?? endX, releasePoint?.y ?? endY); }
  finally { win.removeEventListener("mouseup", released, true); }
  return releasedOutsidePage;
}

function mockSelectionAnalysis(request: SelectionAnalysisRequest): SelectionAnalysis {
  const words = [...request.text.matchAll(/\S+/gu)];
  const firstEnd = words[Math.min(1, words.length - 1)]?.index! + (words[Math.min(1, words.length - 1)]?.[0].length || 0);
  const secondEnd = words[Math.min(2, words.length - 1)]?.index! + (words[Math.min(2, words.length - 1)]?.[0].length || 0);
  const parts = request.kind === "paragraph"
    ? [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(request.text)].map(part => part.segment.trim()).filter(Boolean)
    : [request.text.slice(0, firstEnd), request.text.slice(firstEnd, secondEnd), request.text.slice(secondEnd)].map(part => part.trim()).filter(Boolean);
  return { summary: request.kind === "paragraph" ? "[模拟逻辑] 从背景推进到结论" : "[模拟主干] 解释句子的主要关系",
    blocks: parts.map((text, index) => request.kind === "paragraph"
      ? { text, role: index === 0 ? "背景" : "观点", meaning: "[模拟释义] " + (index === 0 ? "交代讨论背景" : "递进论述"),
        intent: index === 0 ? "交代讨论背景" : "推进本段论点", relation: index === 0 ? "" : "递进" }
      : { text, role: ["主语", "谓语", "状语"][index] || "定语", meaning: "[模拟成分] " + ["主题", "主要关系", "条件或修饰"][index] }) };
}

function silentFixture(sentence: SentenceRef, duration = .6): SpeechClip {
  const rate = 16000;
  const samples = Math.floor(rate * duration);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples * 2, true);
  const timings = alignTimings(sentence, sentence.tokens.map((t, i) => ({ text: t.text,
    start: i * duration / sentence.tokens.length, end: Math.min(duration, (i + 1) * duration / sentence.tokens.length + 0.025) })));
  return { audio: new Blob([bytes], { type: "audio/wav" }), timings, granularity: timings.length ? "word" : "none" };
}

// Hold the first two replies independently. The second clip has already
// been prefetched, so this measures the handoff on Zotero's real media clock.
async function checkSmoothPlayback(doc: Document, report: Record<string, unknown>) {
  const model = buildDocument({ content: [{ content: [{ text: "Water moves. The stream flows. Birds fly." }] }] }, "wait");
  const pending = new Map<number, () => void>(), calls = [0, 0, 0];
  const translated = (index: number) => ({ translation: ["水在运动。", "溪水流淌。", "鸟儿飞翔。"][index],
    glosses: [], contextTruncated: false });
  const output = new HtmlAudioOutput(doc), engine = new Engine(output, {
    speech: async sentence => silentFixture(sentence, .65),
    insight: sentence => new Promise(resolve => {
      const index = model.sentences.indexOf(sentence);
      calls[index]++;
      if (index === 2) resolve(translated(index));
      else pending.set(index, () => resolve(translated(index)));
    })
  });
  const status = (index: number, name: string) => engine.state.index === index && engine.state.status === name;
  let boundary = 0, started = 0;
  const timeline: [number, number, string, number][] = [], testStart = Date.now();
  report.smoothTimeline = timeline;
  const off = engine.subscribe(state => {
    timeline.push([Date.now() - testStart, state.index, state.status, Math.round(output.currentTime * 1000)]);
    if (state.error) report.smoothError = state.error;
    if (!boundary && state.index === 1 && state.status === "buffering") boundary = Date.now();
    if (!started && state.index === 1 && state.status === "playing") started = Date.now();
  });
  try {
    if (model.sentences.length !== 3) throw new Error("Expected three playback test sentences");
    const first = engine.start(model, 0);
    await until(() => pending.has(0), "The first translation was not requested");
    await Zotero.Promise.delay(1700);
    report.initialWaitHeld = status(0, "buffering") && !engine.state.insight;
    pending.get(0)!(); await first;
    await until(() => status(1, "playing") && output.currentTime > .05, "Slow translation blocked the prefetched clip", 4500);
    const wait = engine.metrics.boundaryWaitMs[0];
    report.smoothReadyMs = wait; report.smoothPlayingMs = started - boundary;
    report.boundedTranslationWait = !!boundary && wait >= 1480 && wait < 1900 && !engine.state.insight && pending.has(1);
    pending.get(1)!();
    await until(() => status(1, "playing") && engine.state.insight?.translation === translated(1).translation, "Late translation was not applied");
    report.lateTranslationShown = output.currentTime > 0;
    await until(() => status(2, "playing"), "Playback failed to advance after a late translation");
    report.nextTranslationCorrect = engine.state.insight?.translation === translated(2).translation && calls.every(n => n === 1);
    await until(() => engine.state.status === "complete", "Synthetic playback did not complete");
  } finally { off(); engine.stop(); }
}

async function openTestPreferences(): Promise<any> {
  const win = Cu.waiveXrays(Zotero.Utilities.Internal.openPreferences("listening4reading-preferences"));
  const deadline = Date.now() + 8_000;
  while (!win.document.querySelector('.l4r-settings input[type="password"]') && Date.now() < deadline) await Zotero.Promise.delay(25);
  if (!win.document.querySelector('.l4r-settings input[type="password"]')) throw new Error("Native preferences pane failed to render");
  return win;
}

export async function startup(): Promise<void> {
  const canonical = (path: string): string => { const file = Zotero.File.pathToFile(path); file.normalize(); return file.path; };
  const root = canonical(Services.prefs.getStringPref("extensions.listening4reading.sandboxRoot", ""));
  const profile = canonical(Zotero.Profile.dir);
  if (!PathUtils.filename(root).startsWith("listening4reading-test-") || profile !== PathUtils.join(root, "profile")
    || canonical(Zotero.DataDirectory.dir) !== PathUtils.join(root, "data") || !(await IOUtils.exists(PathUtils.join(root, "SANDBOX_ONLY")))) {
    throw new Error("Refusing native tests outside a verified isolated profile and data directory");
  }
  const report: Record<string, unknown> = { passed: false, version: Zotero.version, profile, data: Zotero.DataDirectory.dir };
  const checkpoint = async (stage: string) => {
    report.stage = stage;
    await IOUtils.writeUTF8(PathUtils.join(root, "progress.json"), JSON.stringify(report, null, 2));
  };
  const nativeErrors = (): string[] => {
    try { return Array.from(Services.console.getMessageArray() as any[]).map(m => String(m.message || m))
      .filter(m => /main\.js|EchoRead|Listening4Reading|Permission denied|TypeError|ReferenceError/.test(m)).slice(-12); }
    catch { return []; }
  };
  try {
    await checkpoint("wait-isolated-library-data");
    const library = Zotero.Libraries.get(Zotero.Libraries.userLibraryID);
    await Promise.race([library.waitForDataLoad("item"), Zotero.Promise.delay(20_000).then(() => {
      if (!library.getDataLoaded("item")) throw new Error("Isolated library initial data loading timed out before fixture import");
    })]);
    report.libraryReadyBeforeImport = library.getDataLoaded("item");
    if (Services.prefs.getStringPref("extensions.listening4reading.sandboxMode", "mock") === "interactive") {
      await startPlugin();
      const item = await Zotero.Attachments.importFromFile({ file: PathUtils.join(root, "fixture.pdf"), libraryID: Zotero.Libraries.userLibraryID });
      const reader = await Zotero.Reader.open(item.id);
      await reader._initPromise;
      const controller = await waitForController(reader);
      const banner = controller.controls.ownerDocument.createElement("span");
      banner.textContent = "隔离测试库 · "; banner.style.color = "#168274";
      controller.controls.prepend(banner);
      if (Services.prefs.getBoolPref("extensions.listening4reading.sandboxSmoke", false)) {
        const settingsWindow = await openTestPreferences();
        report.settingsPaneReady = !!settingsWindow.document.querySelector("#l4r-preferences");
        const passwords = settingsWindow.document.querySelectorAll('.l4r-settings input[type="password"]') as NodeListOf<HTMLInputElement>;
        report.emptyTestCredentials = passwords?.length === 2 && [...passwords].every(input => input.value === "");
        settingsWindow.close();
      }
      report.stage = "interactive-sandbox-ready";
      report.passed = report.settingsPaneReady !== false && report.emptyTestCredentials !== false;
      report.liveServicesTested = false;
      report.productionLibraryUsed = false;
      await IOUtils.writeUTF8(PathUtils.join(root, "report.json"), JSON.stringify(report, null, 2));
      return;
    }
    await checkpoint("save-dummy-credentials");
    await saveConfig({ fish: { key: "sandbox-dummy-fish", model: "isolated-mock", referenceId: "" },
      translation: { key: "sandbox-dummy-translation", baseUrl: "http://127.0.0.1/v1", model: "isolated-mock" }, consented: true, selectionSpeechEnabled: false, selectionLocalSpeech: false });
    disposeSettingsCache();
    const restored = await loadConfig();
    report.credentialsPersisted = restored.fish.key === "sandbox-dummy-fish" && restored.translation.key === "sandbox-dummy-translation";
    if (!report.credentialsPersisted) throw new Error("Sandbox login manager did not persist both test credentials");
    let catalogCalls = 0, speechCalls = 0, insightCalls = 0, selectionAnalysisCalls = 0, selectionTranslationCalls = 0;
    const insightCallsBySentence = new Map<string, number>();
    const selectionTranslationRequests: { text: string; context?: string }[] = [];
    let holdNextAnalysis = false, failNextAnalysis = false, holdNextTranslation = false;
    let heldAnalysis: { request: SelectionAnalysisRequest; finish: (analysis: SelectionAnalysis) => void } | undefined;
    let heldTranslation: { request: { text: string; context?: string }; finish: (translation: string) => void } | undefined;
    let holdNextSpeech = false, failNextSpeech = false;
    let heldSpeech: { signal: AbortSignal; finish: (clip: SpeechClip) => void; sentence: SentenceRef } | undefined;
    const pronunciationRequests: SentenceRef[] = [];
    await startPlugin({ voiceFetcher: async url => {
      if (url.includes("/compat/v1/models")) return new Response(JSON.stringify({ data: [
        { id: "fish-audio/s2.1-pro-free", architecture: { modality: "text->speech" } },
        { id: "fish-audio/s2.1-pro", architecture: { modality: "text->speech" } },
        { id: "fish-audio/asr", architecture: { modality: "audio->text" } }
      ] }));
      if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "isolated-mock" }, { id: "fast-translation" }] }));
      catalogCalls++;
      return new Response(JSON.stringify({ items: [{ _id: url.includes("self=true") ? "test-own-voice" : "test-official-voice", title: "Isolated mock voice", type: "tts", state: "trained", languages: ["en", "zh"] }] }));
    }, providerFactory: (config, context) => ({
      audioScope: "native-mock-voice",
      speech: async (sentence, signal) => {
        speechCalls++;
        if (context?.selectionSpeech) pronunciationRequests.push(sentence);
        if (failNextSpeech) { failNextSpeech = false; throw new Error("[模拟发音故障]"); }
        if (holdNextSpeech) { holdNextSpeech = false; return new Promise<SpeechClip>(finish => { heldSpeech = { sentence, signal, finish }; }); }
        return silentFixture(sentence, context?.selectionSpeech ? 1.8 : .6);
      },
      insight: async sentence => { insightCalls++; insightCallsBySentence.set(sentence.id, (insightCallsBySentence.get(sentence.id) || 0) + 1); return { translation: "[模拟译文] " + sentence.text,
        glosses: config.translation.glossMode === "phrase" && sentence.tokens.length > 2
          ? [{ tokenIds: sentence.tokens.slice(0, 2).map(t => t.id), meaning: "[模拟词组义]" },
            ...sentence.tokens.slice(2).map(t => ({ tokenIds: [t.id], meaning: "[模拟词义] " + t.text }))]
          : sentence.tokens.map(t => ({ tokenIds: [t.id], meaning: "[模拟词义] " + t.text })), contextTruncated: !sentence.contextComplete }; },
      selectionTranslation: async (request: { text: string; context?: string }) => {
        selectionTranslationCalls++; selectionTranslationRequests.push({ ...request });
        if (holdNextTranslation) {
          holdNextTranslation = false;
          return new Promise<string>(finish => { heldTranslation = { request, finish }; });
        }
        return "[模拟整段译文] " + request.text;
      },
      selectionAnalysis: async request => {
        selectionAnalysisCalls++;
        if (failNextAnalysis) { failNextAnalysis = false; throw Object.assign(new Error("[模拟分析故障]"), { responseExcerpt: "[诊断开始]" + "x".repeat(3200) + "[诊断末尾]" }); }
        if (holdNextAnalysis) {
          holdNextAnalysis = false;
          return new Promise<SelectionAnalysis>(finish => { heldAnalysis = { request, finish }; });
        }
        return mockSelectionAnalysis(request);
      }
    }) });
    await checkpoint("import-synthetic-fixture");
    const parent = new Zotero.Item("journalArticle"); parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", "Isolated metadata fixture"); parent.setField("language", "en-US"); await parent.saveTx();
    const french = new Zotero.Item("journalArticle"); french.libraryID = Zotero.Libraries.userLibraryID;
    french.setField("title", "Isolated language catalog fixture"); french.setField("language", "French"); await french.saveTx();
    const item = await Zotero.Attachments.importFromFile({ file: PathUtils.join(root, "fixture.pdf"), parentItemID: parent.id });
    await checkpoint("open-synthetic-fixture");
    let readerOpened = false;
    const reader = await Promise.race([Zotero.Reader.open(item.id), Zotero.Promise.delay(20_000).then(() => {
      if (readerOpened) return;
      report.openReadersAtDeadline = Zotero.Reader._readers.length;
      const library = Zotero.Libraries.get(Zotero.Libraries.userLibraryID);
      report.libraryItemsLoadedAtDeadline = library.getDataLoaded("item");
      throw new Error("Reader opening timed out");
    })]);
    readerOpened = true;
    await Promise.race([reader._initPromise, Zotero.Promise.delay(20_000).then(() => { throw new Error("Reader initialization timed out"); })]);
    const inner = reader._internalReader;
    await checkpoint("load-sdt");
    const sdt = Cu.waiveXrays(await inner._loadSDT());
    if (!sdt) throw new Error("SDT unavailable for synthetic text PDF");
    const blocks = sdt.structure.content;
    report.blocks = blocks.slice(0, 3);
    const locateSourceWord = (nodes: any[], prefix: number[] = []): { node: any; ref: number[] } | undefined => {
      for (let index = 0; index < nodes.length; index++) {
        const node = nodes[index], ref = [...prefix, index];
        if (typeof node.text === "string" && node.text.includes("rock")) return { node, ref };
        const nested = node.content && locateSourceWord(node.content, ref);
        if (nested) return nested;
      }
    };
    const sourceWord = locateSourceWord(blocks);
    if (!sourceWord) throw new Error("Synthetic fixture word missing from SDT");
    const node = sourceWord.node, start = node.text.indexOf("rock");
    report.mapperMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(sdt.mapper));
    report.mappedSourceRef = sourceWord.ref;
    // Independent reference: let Zotero construct its native spans from SDT offsets.
    const position = Cu.waiveXrays(sdt.mapper.sdtToSourcePosition(Cu.cloneInto({
      start: [...sourceWord.ref, start], end: [...sourceWord.ref, start + 4]
    }, reader._iframeWindow)));
    report.wordPosition = position;
    report.nativeReadAloudActive = inner._readAloudManager?.active ?? false;
    const controller = await waitForController(reader);
    await Zotero.Promise.delay(450);
    report.localWarmWithoutServices = !!controller.model && speechCalls === 0 && insightCalls === 0;
    const before = JSON.stringify(sdt.structure);
    const contentWin = controller.adapter!.window as any;
    await checkpoint("native-selection-before-playback");
    const sourceAdapter = controller.adapter!;
    const selectedSentence = controller.model!.sentences.find(sentence => sentence.tokens.length >= 3)!;
    if (!selectedSentence) throw new Error("Synthetic fixture has no multiword sentence");
    const selectionPopup = (selectionWindow = contentWin) => selectionWindow.document.querySelector('.l4r-selection-popup:not([hidden])') as HTMLElement | null;
    const closeSelectionPopup = async (selectionWindow = contentWin) => {
      const close = selectionWindow.document.querySelector('.l4r-selection-close') as HTMLElement | null;
      if (close && selectionPopup(selectionWindow)) singlePointerClick(close);
      await until(() => !selectionPopup(selectionWindow), "Selection popup did not close");
    };
    const captureSelection = async (label: string, selectionWindow = contentWin) => {
      if (report.selectionScreenshotError) return;
      try {
        const outer = Cu.unwaiveXrays(reader._iframeWindow), chrome = Zotero.getMainWindow();
        const contextParent = outer.browsingContext || outer.docShell?.browsingContext;
        if (!contextParent?.currentWindowGlobal?.drawSnapshot) { report.selectionScreenshotSupported = false; return; }
        await new Promise<void>(resolve => selectionWindow.requestAnimationFrame(() => resolve()));
        const snapshot = await Promise.race([contextParent.currentWindowGlobal.drawSnapshot(null, 1, "rgb(255,255,255)"),
          Zotero.Promise.delay(5000).then(() => { throw new Error("Native screenshot capture timed out"); })]);
        const canvas = chrome.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
        canvas.width = snapshot.width; canvas.height = snapshot.height;
        const context = canvas.getContext("2d");
        context.drawImage(snapshot, 0, 0); snapshot.close();
        const binary = chrome.atob(canvas.toDataURL("image/png").split(",")[1]);
        const bytes = Uint8Array.from(binary, (character: string) => character.charCodeAt(0));
        const filename = PathUtils.join(root, "selection-" + label + ".png");
        await IOUtils.write(filename, bytes);
        report.selectionScreenshotSupported = true;
        report.selectionScreenshotMethod = "native WindowGlobalParent.drawSnapshot of outer reader including PDF frames and native toolbar";
        ((report.selectionScreenshots ||= []) as string[]).push(filename);
      } catch (error) { report.selectionScreenshotError = String(error); }
    };
    const nativeToolbarGeometry = (label: string, selectionWindow = contentWin) => {
      const outer = Cu.waiveXrays(reader._iframeWindow);
      const secondary = Cu.waiveXrays(inner)._secondaryView?._iframeWindow;
      const pane = secondary && Cu.waiveXrays(secondary) === selectionWindow ? "secondary-view" : "primary-view";
      const native = outer.document.querySelector(`#reader-ui .split-view > .${pane} .view-popup.selection-popup`);
      const nativeBox = native?.getBoundingClientRect(), card = selectionPopup(selectionWindow)?.getBoundingClientRect();
      if (!nativeBox?.width || !nativeBox.height || !card?.width || !card.height) {
        ((report.selectionNativeToolbarGeometry ||= {}) as Record<string, unknown>)[label] = { pane, nativeVisible: !!nativeBox?.width, popupVisible: !!card?.width };
        return false;
      }
      let mapped = { left: card.left, top: card.top, right: card.right, bottom: card.bottom };
      let current = selectionWindow;
      for (let depth = 0; current !== outer && depth < 8; depth++) {
        const frame = Cu.unwaiveXrays(current).frameElement;
        if (!frame) return false;
        const box = frame.getBoundingClientRect(), scaleX = box.width / (frame.offsetWidth || box.width), scaleY = box.height / (frame.offsetHeight || box.height);
        const left = box.left + frame.clientLeft * scaleX, top = box.top + frame.clientTop * scaleY;
        mapped = { left: left + mapped.left * scaleX, top: top + mapped.top * scaleY,
          right: left + mapped.right * scaleX, bottom: top + mapped.bottom * scaleY };
        current = Cu.waiveXrays(frame.ownerDocument.defaultView);
      }
      const clear = mapped.right <= nativeBox.left - 10 || mapped.left >= nativeBox.right + 10
        || mapped.bottom <= nativeBox.top - 10 || mapped.top >= nativeBox.bottom + 10;
      ((report.selectionNativeToolbarGeometry ||= {}) as Record<string, unknown>)[label] = {
        pane, nativeVisible: true, native: { left: nativeBox.left, top: nativeBox.top, right: nativeBox.right, bottom: nativeBox.bottom },
        echoRead: mapped, arrowBuffer: 10, disjoint: clear
      };
      return clear;
    };
    const selectionButton = controller.controls.querySelector<HTMLButtonElement>('button[data-action="selection-translate"]');
    if (!selectionButton) throw new Error("Independent selection translation toolbar button did not mount");
    await until(() => selectionButton.getAttribute("aria-pressed") === "true", "Selection translation did not default to enabled");
    report.selectionToggleSVG = !!selectionButton.querySelector("svg") && !!selectionButton.getAttribute("aria-label")
      && !!selectionButton.title && selectionButton.querySelector("svg")!.innerHTML !== controller.controls.querySelector('button[data-action="translate"] svg')?.innerHTML;
    singlePointerClick(selectionButton);
    await until(() => selectionButton.getAttribute("aria-pressed") === "false", "Selection toggle did not turn off independently");
    await dragSourceSelection(sourceAdapter, [selectedSentence]);
    await Zotero.Promise.delay(150);
    report.selectionTogglePreservesNativeSelection = !selectionPopup() && !!sourceAdapter.selection()?.text
      && insightCalls === 0 && selectionAnalysisCalls === 0 && selectionTranslationCalls === 0 && speechCalls === 0;
    controller.settingsChanged();
    await until(() => selectionButton.getAttribute("aria-pressed") === "false" && !selectionButton.disabled, "Reloaded settings lost disabled selection preference");
    const selectionDisabledConfig = await loadConfig();
    report.selectionTogglePersistsSettings = selectionDisabledConfig.selectionTranslationEnabled === false && selectionDisabledConfig.translationEnabled;
    singlePointerClick(selectionButton);
    await until(() => selectionButton.getAttribute("aria-pressed") === "true", "Selection toggle did not restore selection translation");
    sourceAdapter.view.clearSelection();
    await dragSourceSelection(sourceAdapter, [selectedSentence]);
    await until(() => !!selectionPopup()?.querySelector('.l4r-selection-translation')?.textContent?.includes("[模拟译文]")
      && !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes("[模拟成分]"), "Selected sentence did not show translation and structure");
    report.selectionSentenceStructure = selectionPopup()?.dataset.kind === "sentence"
      && !!selectionPopup()?.querySelector('.l4r-analysis-block[data-role="主语"]');
    const selectedBox = selectionPopup()!.getBoundingClientRect();
    report.selectionPopupWithinViewport = selectedBox.width > 0 && selectedBox.height > 0 && selectedBox.left >= 0 && selectedBox.top >= 0
      && selectedBox.right <= contentWin.innerWidth && selectedBox.bottom <= contentWin.innerHeight;
    report.selectionBeforePlaybackWithoutSpeech = speechCalls === 0 && (!controller.engine || controller.engine.state.status === "idle");
    const surfaceStyle = contentWin.getComputedStyle(selectionPopup());
    const surfaceColor: string = surfaceStyle.backgroundColor;
    const surfaceChannels = surfaceColor.match(/[\d.]+/gu)?.map(Number) || [];
    report.selectionSurfaceColor = surfaceColor;
    report.selectionOpaqueSurface = (surfaceChannels.length === 3 || surfaceChannels[3] === 1) && surfaceStyle.opacity === "1"
      && contentWin.getComputedStyle(selectionPopup()!.parentElement).opacity === "1";
    const sentenceAnalysis = selectionPopup()!.querySelector('.l4r-selection-analysis') as HTMLElement;
    const sentenceTranslation = selectionPopup()!.querySelector('.l4r-selection-translation') as HTMLElement;
    report.selectionAnalysisAboveTranslation = !!(sentenceAnalysis.compareDocumentPosition(sentenceTranslation) & 4)
      && sentenceAnalysis.getBoundingClientRect().bottom <= sentenceTranslation.getBoundingClientRect().top;
    report.selectionTranslationDivider = parseFloat(contentWin.getComputedStyle(sentenceTranslation).borderTopWidth) > 0;
    const sentenceBlocks = [...selectionPopup()!.querySelectorAll<HTMLElement>('.l4r-analysis-block')];
    const sourceColors = sentenceBlocks.map(block => contentWin.getComputedStyle(block.querySelector('.l4r-analysis-text')).backgroundColor);
    report.selectionPhraseRows = sentenceBlocks.length >= 3 && sentenceBlocks.every(block => {
      const role = block.querySelector('.l4r-analysis-role')!, text = block.querySelector('.l4r-analysis-text')!, meaning = block.querySelector('.l4r-analysis-meaning')!;
      return !!role && !!text && !!meaning && role.getBoundingClientRect().bottom <= text.getBoundingClientRect().top + 1
        && text.getBoundingClientRect().bottom <= meaning.getBoundingClientRect().top + 1;
    });
    report.selectionUnboxedPhrases = sentenceBlocks.every(block => parseFloat(contentWin.getComputedStyle(block).borderLeftWidth) === 0
      && ["transparent", "rgba(0, 0, 0, 0)"].includes(contentWin.getComputedStyle(block).backgroundColor));
    report.selectionRoleTints = new Set(sourceColors).size >= 2 && sourceColors.every(color => !["transparent", "rgba(0, 0, 0, 0)"].includes(color));
    report.selectionNoExtraAnalysisRows = !selectionPopup()!.querySelector('.l4r-analysis-summary,.l4r-analysis-intent,.l4r-analysis-relation');
    report.selectionSentenceBounded = selectedBox.width <= Math.min(680, contentWin.innerWidth - 24) + 1
      && selectionPopup()!.scrollWidth <= selectionPopup()!.clientWidth + 1;
    const sentenceBlocksStyle = contentWin.getComputedStyle(selectionPopup()!.querySelector('.l4r-analysis-blocks'));
    const sentenceBlockDisplay = sentenceBlocksStyle.display, sentenceBlockWrap = sentenceBlocksStyle.flexWrap;
    await captureSelection("sentence");
    const analysesAfterSentence = selectionAnalysisCalls, insightsAfterSentence = insightCalls;
    await closeSelectionPopup();
    await dragSourceSelection(sourceAdapter, [selectedSentence]);
    try { await until(() => !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes("[模拟成分]"), "Repeated sentence selection did not restore analysis"); }
    catch (error) {
      report.selectionRepeatDiagnostic = { selection: sourceAdapter.selection()?.text, kind: sourceAdapter.selection()?.kind,
        popup: selectionPopup()?.textContent, pointerDown: sourceAdapter.view._pointerDownTriggered, action: sourceAdapter.view.action?.type };
      throw error;
    }
    report.selectionRepeatReusesCache = selectionAnalysisCalls === analysesAfterSentence && insightCalls === insightsAfterSentence;
    await closeSelectionPopup();
    const selectedWord = selectedSentence.tokens[0];
    await dragSourceSelection(sourceAdapter, [selectedSentence], [selectedWord.id]);
    await until(() => selectionPopup()?.dataset.kind === "word"
      && !!selectionPopup()?.querySelector('.l4r-selection-translation')?.textContent?.includes("[模拟词义] " + selectedWord.text), "Word selection did not reuse its contextual gloss");
    report.selectionWordReusesGloss = insightCalls === insightsAfterSentence && selectionAnalysisCalls === analysesAfterSentence;
    const wordBox = selectionPopup()!.getBoundingClientRect();
    report.selectionWordCompact = wordBox.width <= 240 && wordBox.height <= 160
      && parseFloat(contentWin.getComputedStyle(selectionPopup()!.querySelector('.l4r-selection-translation')).fontSize) <= 13;
    report.selectionPrimaryAvoidsNativeToolbar = nativeToolbarGeometry("primary-word");
    await captureSelection("word");
    // A keyboard lookup must update the native PDF selection too. Round-trip
    // to the original range so later copy and geometry tests still use it.
    const wordCounts = [speechCalls, insightCalls, selectionAnalysisCalls, selectionTranslationCalls].join();
    const wordPanel = selectionPopup()!, wordHeader = wordPanel.querySelector("header");
    const initialBox = wordPanel.getBoundingClientRect();
    let stableFrames = 0;
    const checkWordFrame = () => {
      const panel = selectionPopup(), box = panel?.getBoundingClientRect();
      if (!box || panel !== wordPanel || panel.querySelector("header") !== wordHeader ||
        contentWin.getComputedStyle(panel).visibility !== "visible" ||
        Math.abs(box.left - initialBox.left) > 1 || Math.abs(box.top - initialBox.top) > 1 ||
        Math.abs(box.width - initialBox.width) > 1 || Math.abs(box.height - initialBox.height) > 1) {
        throw new Error("Keyboard navigation remounted, hid or moved the word panel on the same line");
      }
      stableFrames++;
    };
    for (const [key, token] of [["]", selectedSentence.tokens[1]], ["[", selectedWord]] as const) {
      const event = new contentWin.KeyboardEvent("keydown", Cu.cloneInto({ key, bubbles: true, cancelable: true }, contentWin));
      contentWin.document.body.dispatchEvent(event);
      checkWordFrame();
      for (let frame = 0; frame < 5; frame++) {
        await new Promise<void>(resolve => contentWin.requestAnimationFrame(() => resolve()));
        checkWordFrame();
      }
      await until(() => sourceAdapter.selection()?.text === token.text && selectionPopup()?.dataset.kind === "word"
        && !!selectionPopup()?.querySelector(".l4r-selection-translation")?.textContent?.includes("[模拟词义] " + token.text),
      "Word navigation did not update the highlighted text and contextual gloss");
      checkWordFrame();
    }
    report.selectionStableFrames = stableFrames;
    report.selectionWordNavigation = [speechCalls, insightCalls, selectionAnalysisCalls, selectionTranslationCalls].join() === wordCounts;
    const nativeToolbar = Cu.waiveXrays(reader._iframeWindow).document.querySelector('#reader-ui .split-view > .primary-view .view-popup.selection-popup');
    if (!nativeToolbar) throw new Error("Native primary selection toolbar missing before reflow regression");
    const oldToolbarBox = nativeToolbar.getBoundingClientRect();
    const oldWordOuter = (report.selectionNativeToolbarGeometry as any)["primary-word"].echoRead;
    const originalTranslate = nativeToolbar.style.getPropertyValue("translate"), originalTranslatePriority = nativeToolbar.style.getPropertyPriority("translate");
    let forcedToolbarOverlap = false, movedAfterReflow = false;
    try {
      nativeToolbar.style.setProperty("translate", `${oldWordOuter.left - oldToolbarBox.left}px ${oldWordOuter.top - oldToolbarBox.top}px`, "important");
      const movedToolbarBox = nativeToolbar.getBoundingClientRect();
      forcedToolbarOverlap = movedToolbarBox.left < oldWordOuter.right && movedToolbarBox.right > oldWordOuter.left
        && movedToolbarBox.top < oldWordOuter.bottom && movedToolbarBox.bottom > oldWordOuter.top;
      await until(() => nativeToolbarGeometry("primary-word-reflow"), "Zotero EchoRead did not avoid the native toolbar after its outer-document position changed");
      const newWordOuter = (report.selectionNativeToolbarGeometry as any)["primary-word-reflow"].echoRead;
      movedAfterReflow = Math.abs(newWordOuter.left - oldWordOuter.left) + Math.abs(newWordOuter.top - oldWordOuter.top) >= 5;
      await captureSelection("word-toolbar-reflow");
    } finally {
      if (originalTranslate) nativeToolbar.style.setProperty("translate", originalTranslate, originalTranslatePriority);
      else nativeToolbar.style.removeProperty("translate");
    }
    await until(() => nativeToolbarGeometry("primary-word-restored"), "Zotero EchoRead did not avoid the restored native selection toolbar");
    report.selectionNativeToolbarReflow = forcedToolbarOverlap && movedAfterReflow;
    await closeSelectionPopup();
    const referenceText = "Measuring the changes in soil temperature at the garden boundary on summer days is useful for planning the shade plants need.";
    const referenceBlocks = [
      ["Measuring", "主语", "测量"], ["the changes", "宾语", "变化"], ["in soil temperature", "定语", "土壤温度的"],
      ["at the garden boundary", "定语", "在花园边缘的"], ["on summer days", "定语", "夏日的"], ["is", "谓语", "是"],
      ["useful", "表语", "有用的"], ["for planning the shade", "状语", "有助于安排遮阴"], ["plants", "主语", "植物"], ["need", "谓语", "需要"], [".", "标点", ""]
    ].map(([text, role, meaning]) => ({ text, role, meaning }));
    const referenceAnchor = sourceAdapter.selection()!;
    // Reproduce a long speech error alongside a selected word and a Chinese translation.
    for (const [text, meaning] of [["pressure", "压力"], ["intuition", "直觉"]]) {
      const popup = new SelectionPopup({ ...referenceAnchor, text, kind: "word", fragments: [] },
        () => popup.dispose(), () => {}, () => sourceAdapter.selectionObstacles(contentWin), { replay() {} });
      popup.pronunciation("error", "TypeError: can't access property 0, span.blockRef is undefined");
      popup.translated(meaning, true);
      const card = popup.root.querySelector<HTMLElement>(".l4r-selection-popup")!;
      const title = card.querySelector<HTMLElement>("header > span")!;
      const range = contentWin.document.createRange(); range.selectNodeContents(title);
      const status = card.querySelector(".l4r-selection-pronunciation")!.getBoundingClientRect();
      const actions = card.querySelector(".l4r-selection-actions")!.getBoundingClientRect();
      if (title.textContent !== text || range.getClientRects().length !== 1 || status.top < Math.max(actions.bottom, title.getBoundingClientRect().bottom)
        || card.scrollWidth > card.clientWidth + 1 || !popup.copyText().includes(meaning)) throw new Error(`Word layout failed for ${text}`);
      if (text === "pressure") await captureSelection("word-speech-error");
      popup.dispose();
    }
    report.selectionWordSpeechErrorLayout = true;
    // A key outside the dictionary alphabet takes the real "missing" path
    // without accessing any files or depending on a user's dictionary.
    for (const [translate, speak] of [[true, true], [true, false], [false, true], [false, false]]) {
      const popup = new SelectionPopup({ ...referenceAnchor, text: "unknown@", kind: "word", fragments: [] },
        () => popup.dispose(), () => {}, () => [], speak ? { replay() {} } : undefined, translate);
      const lookup = popup.showDictionary({ kind: "mdict", index: "/synthetic.mdx", accent: "us" }, true);
      const verify = () => {
        const card = popup.root.querySelector<HTMLElement>(".l4r-selection-popup");
        if (!!card !== (translate || speak) || popup.root.querySelector(".l4r-word-dictionary, .l4r-word-tools, [data-dictionary]")
          || (card && (card.querySelector("header > span")?.textContent !== "unknown@"
            || !!card.querySelector(".l4r-selection-speech-button") !== speak))) throw new Error("A dictionary miss affected the selection popup");
      };
      verify();
      if (translate) popup.translated("模拟译文", true);
      await lookup; verify();
      if (translate && !popup.copyText().includes("模拟译文")) throw new Error("Lost translation on dictionary miss");
      popup.dispose();
    }
    report.missingDictionaryEntry = true;
    const referencePopup = new SelectionPopup({ ...referenceAnchor, text: referenceText, kind: "sentence", fragments: [] },
      () => referencePopup.dispose(), () => {}, () => sourceAdapter.selectionObstacles(contentWin));
    referencePopup.analyzed({ summary: "", blocks: referenceBlocks });
    referencePopup.translated("测量夏日花园边缘的土壤温度变化，有助于按植物的需要安排遮阴。", true);
    report.selectionReferenceFixture = { kind: "reference-layout-only renderer fixture in isolated native Zotero; not text selected from fixture PDF",
      source: referenceText, blocks: referenceBlocks.length, rendered: referencePopup.root.querySelectorAll('.l4r-analysis-block').length === referenceBlocks.length };
    await captureSelection("reference-layout");
    referencePopup.dispose();
    await checkpoint("native-reported-sentence-and-paragraph-cases");
    const reportedReplies: { calls: number; blocks: number; expected: number; sourceMatches: boolean; units: number; expectedUnits: number }[] = [];
    for (let index = 0; index < sentenceReplyCases.length; index++) {
      const fixture = sentenceReplyCases[index]; let calls = 0, units = 0;
      const parsed = await analyzeSelection({ kind: "sentence", text: fixture.text, sentences: [fixture.text] },
        { baseUrl: "http://127.0.0.1/v1", key: "native-reported-reply-mock", model: "example-translator" }, new AbortController().signal,
        async (_url, init) => {
          calls++; units = JSON.parse(JSON.parse(String(init.body)).messages[1].content).units.length;
          return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: fixture.content } }] }));
        });
      reportedReplies.push({ calls, blocks: parsed.blocks.length, expected: fixture.blocks, units, expectedUnits: fixture.units,
        sourceMatches: parsed.blocks.map(block => block.text).join(" ").replace(/\s/gu, "") === fixture.text.replace(/\s/gu, "") });
      const popup = new SelectionPopup({ ...referenceAnchor, text: fixture.text, kind: "sentence", fragments: [] },
        () => popup.dispose(), () => {}, () => sourceAdapter.selectionObstacles(contentWin));
      popup.analyzed(parsed); popup.translated("使用模拟回复检查语法片段和原文的对应关系。", true);
      await captureSelection("reported-sentence-" + (index + 1)); popup.dispose();
    }
    report.selectionReportedSentenceDiagnostics = reportedReplies;
    report.selectionReportedSentenceReplies = reportedReplies.every(reply => reply.calls === 1 && reply.blocks === reply.expected
      && reply.sourceMatches && reply.units === reply.expectedUnits);
    const rolePopup = new SelectionPopup({ ...referenceAnchor, text: paragraphRoleCase.map(block => block.text).join(" "), kind: "paragraph", fragments: [] },
      () => rolePopup.dispose(), () => {}, () => sourceAdapter.selectionObstacles(contentWin));
    rolePopup.analyzed({ summary: "", blocks: paragraphRoleCase.map(block => ({ ...block })) });
    rolePopup.translated("图书馆每小时记录各阅览室的温度。读者说有些座位更暖。正午阳光照向南墙边的书桌，前两排很快升温，中间过道旁依然凉爽。阴天时温差几乎消失。", true);
    const roleUnits = [...rolePopup.root.querySelectorAll<HTMLElement>('.l4r-analysis-block')];
    const roleFills = roleUnits.map(block => contentWin.getComputedStyle(block.querySelector('.l4r-analysis-text')).backgroundColor);
    report.selectionParagraphInlineAnnotations = roleUnits.length === paragraphRoleCase.length && roleUnits.every((block, index) => {
      const prefix = block.querySelector('.l4r-analysis-prefix')!, meaning = block.querySelector('.l4r-analysis-meaning')!;
      const source = block.querySelector('.l4r-analysis-text')!, annotation = block.querySelector('.l4r-analysis-annotation')!;
      return !block.querySelector('.l4r-analysis-role') && prefix.textContent === paragraphRoleCase[index].role + "："
        && meaning.textContent === paragraphRoleCase[index].meaning && prefix.parentElement === meaning.parentElement
        && Math.abs(prefix.getBoundingClientRect().top - meaning.getBoundingClientRect().top) < 1
        && source.getBoundingClientRect().bottom <= annotation.getBoundingClientRect().top + 1;
    });
    report.selectionParagraphRoleColors = new Set(roleFills.slice(0, 3)).size === 3 && new Set(roleFills.slice(2)).size === 1;
    const colourPixel = (colour: string): number[] => {
      const canvas = contentWin.document.createElement("canvas"); canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!; context.fillStyle = colour; context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    report.selectionParagraphPrefixTintsMatch = roleUnits.every((block, index) => {
      const prefix = contentWin.getComputedStyle(block.querySelector('.l4r-analysis-prefix'));
      const ink = colourPixel(prefix.color), tint = colourPixel(roleFills[index]);
      return Number(prefix.fontWeight) >= 600 && tint[3] > 0 && ink.slice(0, 3).every((channel, index) => Math.abs(channel - tint[index]) <= 4);
    });
    report.selectionParagraphAnnotationCopy = rolePopup.copyText().includes("背景：介绍图书馆记录各阅览室温度的方式");
    report.selectionParagraphRoleColorDiagnostics = roleUnits.map((block, index) => ({ role: paragraphRoleCase[index].role,
      fill: roleFills[index], prefix: contentWin.getComputedStyle(block.querySelector('.l4r-analysis-prefix')).color }));
    await captureSelection("reported-paragraph"); rolePopup.dispose();
    const selectedParagraph = controller.model!.sentences.filter(sentence => sentence.paragraphId === selectedSentence.paragraphId);
    if (selectedParagraph.length < 2) throw new Error("Synthetic paragraph has fewer than two sentences");
    const insightsBeforeParagraph = insightCalls, translationsBeforeParagraph = selectionTranslationCalls, analysesBeforeParagraph = selectionAnalysisCalls;
    holdNextTranslation = true;
    await dragSourceSelection(sourceAdapter, selectedParagraph);
    await until(() => !!heldTranslation && selectionPopup()?.dataset.kind === "paragraph"
      && !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes("[模拟释义]"), "Paragraph selection did not show logical structure");
    const paragraphSource = selectionPopup()!.querySelector('.l4r-selection-source')!.textContent;
    report.selectionParagraphWholeRequest = selectionTranslationCalls === translationsBeforeParagraph + 1
      && heldTranslation!.request.text === paragraphSource && paragraphSource === selectedParagraph.map(sentence => sentence.text).join(" ");
    report.selectionParagraphParallelAnalysis = selectionAnalysisCalls === analysesBeforeParagraph + 1
      && selectionPopup()!.querySelector('.l4r-selection-analysis')!.getAttribute("aria-busy") === "false";
    report.selectionParagraphNoEarlyWarming = insightCalls === insightsBeforeParagraph;
    report.selectionParagraphNoPartialTranslation = selectionPopup()!.querySelector('.l4r-selection-translation')!.getAttribute("aria-busy") === "true"
      && !selectionPopup()!.querySelector('.l4r-selection-translation')!.textContent?.includes("[模拟译文]")
      && !selectionPopup()!.querySelector('.l4r-selection-translation')!.textContent?.includes("[模拟整段译文]");
    const paragraphBlocksStyle = contentWin.getComputedStyle(selectionPopup()!.querySelector('.l4r-analysis-blocks'));
    report.selectionParagraphFlowingLayout = paragraphBlocksStyle.display === "flex" && paragraphBlocksStyle.flexWrap === "wrap"
      && paragraphBlocksStyle.display === sentenceBlockDisplay && paragraphBlocksStyle.flexWrap === sentenceBlockWrap;
    const completeParagraphTranslation = "[模拟整段译文] " + heldTranslation!.request.text;
    heldTranslation!.finish(completeParagraphTranslation);
    await until(() => selectionPopup()?.querySelector('.l4r-selection-translation')?.textContent === completeParagraphTranslation
      && selectionPopup()?.querySelector('.l4r-selection-translation')?.getAttribute("aria-busy") === "false", "Paragraph translation did not arrive as one complete result");
    report.selectionParagraphLogic = (selectionPopup()?.querySelectorAll('.l4r-analysis-block').length || 0) >= 2
      && !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes("交代讨论背景")
      && !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes("递进");
    const paragraphBox = selectionPopup()!.getBoundingClientRect();
    const paragraphAnalysis = selectionPopup()!.querySelector('.l4r-selection-analysis')!, paragraphTranslation = selectionPopup()!.querySelector('.l4r-selection-translation')!;
    report.selectionParagraphAnalysisAboveTranslation = !!(paragraphAnalysis.compareDocumentPosition(paragraphTranslation) & 4)
      && paragraphAnalysis.getBoundingClientRect().bottom <= paragraphTranslation.getBoundingClientRect().top;
    report.selectionParagraphBounded = paragraphBox.width <= Math.min(680, contentWin.innerWidth - 24) + 1
      && paragraphBox.height <= contentWin.innerHeight - 24 && selectionPopup()!.scrollWidth <= selectionPopup()!.clientWidth + 1;
    report.selectionParagraphNoExtraRows = !selectionPopup()!.querySelector('.l4r-analysis-summary,.l4r-analysis-intent,.l4r-analysis-relation');
    const sentenceUnits = [...selectionPopup()!.querySelectorAll<HTMLElement>('.l4r-analysis-block')];
    report.selectionParagraphSentenceUnits = sentenceUnits.length === selectedParagraph.length && sentenceUnits.every((unit, index) =>
      unit.querySelector('.l4r-analysis-text')?.textContent === selectedParagraph[index].text);
    report.selectionParagraphLeftAligned = [...selectionPopup()!.querySelectorAll<HTMLElement>('.l4r-analysis-block')].every(block =>
      ["start", "left"].includes(contentWin.getComputedStyle(block).textAlign));
    report.selectionParagraphContinuousUnits = selectionPopup()!.querySelectorAll('.l4r-analysis-blocks').length === 1
      && !selectionPopup()!.querySelector('.l4r-analysis-sentence,.l4r-analysis-sentence-label')
      && parseFloat(paragraphBlocksStyle.rowGap) <= 5 && parseFloat(paragraphBlocksStyle.columnGap) <= 3;
    report.selectionPanelCopySVG = !!selectionPopup()!.querySelector('button[aria-label="复制面板内容"] svg');
    singlePointerClick(selectionPopup()!.querySelector('button[aria-label="复制面板内容"]') as HTMLElement);
    const paragraphClipboard = clipboardText();
    report.selectionPanelCopiesCompleteContent = paragraphClipboard.includes(completeParagraphTranslation)
      && selectedParagraph.every(sentence => paragraphClipboard.includes(sentence.text)) && paragraphClipboard.includes("[模拟释义]");
    report.selectionClipboardDiagnostic = { characters: paragraphClipboard.length, expectedHeader: paragraphClipboard.startsWith("原文\n"), errors: [...clipboardErrors] };
    await captureSelection("paragraph");
    const firstSentence = controller.model!.sentences[0];
    await until(() => selectedParagraph.every(sentence => insightCallsBySentence.get(sentence.id) === 1), "Completed paragraph translation did not warm its playback sentences");
    report.selectionParagraphWarmsSentences = selectedParagraph.every(sentence => insightCallsBySentence.get(sentence.id) === 1) && speechCalls === 0;
    const firstInsightCallsBeforePlayback = insightCallsBySentence.get(firstSentence.id);
    await closeSelectionPopup();
    const translationsAfterParagraph = selectionTranslationCalls, analysesAfterParagraph = selectionAnalysisCalls;
    await dragSourceSelection(sourceAdapter, selectedParagraph);
    await until(() => selectionPopup()?.querySelector('.l4r-selection-translation')?.textContent === completeParagraphTranslation
      && !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes("[模拟释义]"), "Repeated paragraph selection did not restore complete cached translation");
    report.selectionParagraphDirectCache = selectionTranslationCalls === translationsAfterParagraph && selectionAnalysisCalls === analysesAfterParagraph;
    await closeSelectionPopup();
    report.selectionCloseButton = !selectionPopup();
    const gutterRect = sourceAdapter.screenRects(sourceAdapter.positions(selectedSentence)).at(-1)!;
    const gutterY = (gutterRect.top + gutterRect.bottom) / 2;
    const pageBox = contentWin.document.querySelector('.page').getBoundingClientRect();
    const gutterX = [pageBox.right + 6, pageBox.left - 6, 8, contentWin.innerWidth - 16].find(x => x >= 0 && x < contentWin.innerWidth
      && !contentWin.document.elementFromPoint(x, gutterY)?.closest('.page')
      && !!contentWin.document.elementFromPoint(x, gutterY)?.closest('#viewerContainer'));
    if (gutterX === undefined) throw new Error("Synthetic PDF viewport has no viewer gutter for release regression");
    const gutterReleaseOutsidePage = await dragSourceSelection(sourceAdapter, [selectedSentence], undefined, { x: gutterX, y: gutterY });
    const gutterNativeSelection = sourceAdapter.selection();
    try {
      await until(() => {
        const translated = selectionPopup()?.querySelector('.l4r-selection-translation')?.textContent || "";
        return /^\[模拟(?:整段)?译文\]/u.test(translated) && !!gutterNativeSelection?.text && translated.includes(gutterNativeSelection.text);
      }, "Releasing a source drag in the viewer gutter did not translate the actual native selection");
    }
    catch (error) {
      const selectionReader = (controller as any).selectionReader;
      report.selectionGutterDiagnostic = { gutterX, gutterY, releasedOutsidePage: gutterReleaseOutsidePage,
        selection: sourceAdapter.selection()?.text, rawRanges: sourceAdapter.view._selectionRanges?.map((range: any) => range.text),
        pointerDown: sourceAdapter.view._pointerDownTriggered, gesture: !!selectionReader.gesture, timer: !!selectionReader.timer,
        popup: selectionPopup()?.textContent, scrolling: sourceAdapter.view._scrolling };
      throw error;
    }
    report.selectionGutterRelease = gutterReleaseOutsidePage && !!gutterNativeSelection?.text
      && selectionPopup()?.querySelector('.l4r-selection-source')?.textContent === gutterNativeSelection.text;
    await closeSelectionPopup();
    const retrySentence = selectedParagraph.find(sentence => sentence.id !== selectedSentence.id && sentence.tokens.length >= 3);
    if (!retrySentence) throw new Error("Synthetic paragraph has no uncached sentence analysis for retry regression");
    failNextAnalysis = true;
    await dragSourceSelection(sourceAdapter, [retrySentence]);
    // A cached result can arrive before the first placement frame. Wait
    // for the actual hit target before synthesizing a click or a drag.
    await until(() => selectionPopup()?.dataset.placement === "visible"
      && !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes('[模拟分析故障]')
      && !!selectionPopup()?.querySelector('.l4r-selection-translation')?.textContent?.includes('[模拟译文]')
      && !(selectionPopup()?.querySelector('.l4r-selection-retry') as HTMLElement | undefined)?.hidden, "Mock analysis failure did not retain translation and offer retry");
    const translationBeforeRetry = selectionPopup()!.querySelector('.l4r-selection-translation')!.textContent;
    const errorPopup = selectionPopup()!, errorPanel = (controller as any).selectionReader.popup;
    const errorAnalysis = errorPopup.querySelector('.l4r-selection-analysis') as HTMLElement;
    report.selectionDiagnosticNotClipped = errorAnalysis.querySelector('pre')!.textContent!.endsWith("[诊断末尾]")
      && errorAnalysis.querySelector('pre')!.textContent!.length > 3200;
    singlePointerClick(errorPopup.querySelector('button[aria-label="复制面板内容"]') as HTMLElement);
    const errorClipboard = clipboardText();
    report.selectionErrorCopyIncludesDiagnostic = errorClipboard.includes("[模拟分析故障]") && errorClipboard.includes("[诊断末尾]")
      && errorClipboard.includes(translationBeforeRetry!);
    const errorRange = contentWin.document.createRange(), errorText = errorAnalysis.firstChild!;
    errorRange.setStart(errorText, 0); errorRange.setEnd(errorText, errorText.textContent!.length);
    const errorRect = errorRange.getBoundingClientRect();
    const errorY = (errorRect.top + errorRect.bottom) / 2;
    mouseEvent(contentWin, "mousedown", errorRect.left + .1, errorY);
    await Zotero.Promise.delay(20);
    mouseEvent(contentWin, "mousemove", errorRect.right + .2, errorY);
    await Zotero.Promise.delay(20);
    mouseEvent(contentWin, "mouseup", errorRect.right + .2, errorY);
    const selectedErrorText = errorPanel.selectedText();
    report.selectionPanelTextDrag = selectedErrorText.includes("模拟分析故障") && selectionPopup() === errorPopup;
    errorAnalysis.dispatchEvent(new contentWin.KeyboardEvent("keydown", Cu.cloneInto({ key: "c", metaKey: true, bubbles: true, cancelable: true }, contentWin)));
    errorAnalysis.dispatchEvent(new contentWin.KeyboardEvent("keyup", Cu.cloneInto({ key: "c", metaKey: true, bubbles: true, cancelable: true }, contentWin)));
    report.selectionPanelKeyboardCopy = clipboardText() === selectedErrorText
      && selectedErrorText.includes("模拟分析故障");
    errorAnalysis.dispatchEvent(new contentWin.KeyboardEvent("keydown", Cu.cloneInto({ key: "a", ctrlKey: true, bubbles: true, cancelable: true }, contentWin)));
    errorAnalysis.dispatchEvent(new contentWin.KeyboardEvent("keyup", Cu.cloneInto({ key: "a", ctrlKey: true, bubbles: true, cancelable: true }, contentWin)));
    report.selectionPanelSelectAll = errorPanel.selectedText().includes("[诊断末尾]") && errorPanel.selectedText().includes(translationBeforeRetry!);
    contentWin.getSelection()?.removeAllRanges();
    report.selectionPanelSelectableStyles = [...errorPopup.querySelectorAll<HTMLElement>('.l4r-selection-source,.l4r-selection-analysis,.l4r-selection-translation,pre')]
      .every(node => contentWin.getComputedStyle(node).userSelect === "text");
    const insightsBeforeRetry = insightCalls, analysesBeforeRetry = selectionAnalysisCalls;
    sourceAdapter.view.clearSelection();
    if (sourceAdapter.selection()) throw new Error("Retry regression did not clear native PDF selection");
    if (!selectionPopup()) throw new Error("Clearing native PDF selection unexpectedly dismissed captured-text popup");
    singlePointerClick(selectionPopup()!.querySelector('.l4r-selection-retry') as HTMLElement);
    await until(() => !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes('[模拟成分]'), "Retry did not analyze captured text after native ranges cleared");
    report.selectionRetryCapturedText = selectionPopup()?.querySelector('.l4r-selection-source')?.textContent === retrySentence.text
      && !sourceAdapter.selection() && selectionAnalysisCalls === analysesBeforeRetry + 1;
    report.selectionRetryKeepsTranslation = selectionPopup()?.querySelector('.l4r-selection-translation')?.textContent === translationBeforeRetry
      && insightCalls === insightsBeforeRetry;
    await closeSelectionPopup();
    const staleSentence = controller.model!.sentences.find(sentence => sentence.paragraphId !== selectedSentence.paragraphId && sentence.tokens.length >= 3)!;
    if (!staleSentence) throw new Error("Synthetic fixture has no independent sentence for cancellation");
    holdNextAnalysis = true;
    await dragSourceSelection(sourceAdapter, [staleSentence]);
    await until(() => !!heldAnalysis && !!selectionPopup(), "Delayed selection analysis did not start");
    contentWin.document.body.dispatchEvent(new contentWin.KeyboardEvent("keydown", Cu.cloneInto({ key: "Escape", bubbles: true, cancelable: true }, contentWin)));
    contentWin.document.body.dispatchEvent(new contentWin.KeyboardEvent("keyup", Cu.cloneInto({ key: "Escape", bubbles: true, cancelable: true }, contentWin)));
    await until(() => !selectionPopup(), "Escape did not dismiss selected-text popup");
    heldAnalysis!.finish(mockSelectionAnalysis(heldAnalysis!.request));
    await Zotero.Promise.delay(120);
    report.selectionEscapeDiscardsLateAnalysis = !selectionPopup() && speechCalls === 0;
    sourceAdapter.view.clearSelection();
    await checkpoint("native-selection-json-repair");
    const malformedAnalysis = '[{"text":"The rock","role":"主语","meaning":"岩石"},';
    const recoverableAnalysis = '<think>draft</think>\nHere:\n```json\n[{"text":"The rock","role":"主语","meaning":"岩石",},{"text":"deforms","role":"谓语","meaning":"变形"},{"text":".","role":"标点","meaning":""},]\n```\nDone.';
    const analysisRepairBodies: any[] = [];
    const repairedAnalysis = await analyzeSelection({ kind: "sentence", text: "The rock deforms." },
      { baseUrl: "http://127.0.0.1/v1", key: "native-json-repair-mock", model: "native-analysis-parser" }, new AbortController().signal,
      async (_url, init) => {
        analysisRepairBodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: analysisRepairBodies.length === 1 ? malformedAnalysis : recoverableAnalysis } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } });
      });
    const analysisCorrection = JSON.parse(analysisRepairBodies[1]?.messages?.at(-1)?.content || "{}");
    report.selectionAnalysisMalformedJSONRecovery = analysisRepairBodies.length === 2
      && analysisRepairBodies[1]?.response_format === undefined && analysisCorrection.previousOutput === malformedAnalysis
      && typeof analysisCorrection.validationError === "string" && !!analysisCorrection.validationError
      && repairedAnalysis.summary === "" && repairedAnalysis.blocks.length === 3
      && repairedAnalysis.blocks.map(block => block.text).join(" ") === "The rock deforms .";
    await checkpoint("native-standalone-pronunciation");
    report.selectionSpeechDefaultOn = defaultConfig().selectionSpeechEnabled;
    const speechConfig = await loadConfig(); speechConfig.selectionSpeechEnabled = true; await saveConfig(speechConfig);
    await dragSourceSelection(sourceAdapter, [selectedSentence], [selectedWord.id]);
    await until(() => selectionPopup()?.querySelector('.l4r-selection-pronunciation')?.getAttribute('data-status') === "playing", "Standalone word pronunciation did not play");
    const pronunciationReader = (controller as any).selectionReader, pronunciationOutput = pronunciationReader.speech.output;
    report.selectionSpeechOnlySelectedText = pronunciationRequests.at(-1)?.text === selectedWord.text
      && pronunciationRequests.at(-1)?.paragraphText === selectedWord.text && pronunciationRequests.at(-1)?.tokens.length === 1;
    await until(() => !!contentWin.document.querySelector('.l4r-selection-word-highlight'), "Selection word timestamps did not highlight original PDF text");
    report.selectionSpeechWordHighlight = !!pronunciationRequests.at(-1)?.units.hasSources
      && contentWin.getComputedStyle(contentWin.document.querySelector('.l4r-selection-word-highlight')).pointerEvents === "none";
    report.selectionPanelAllButtonsSVG = [...selectionPopup()!.querySelectorAll<HTMLButtonElement>('button')].every(button => !!button.querySelector('svg')
      && !!button.getAttribute('aria-label') && !!button.title && button.getBoundingClientRect().width <= 26);
    report.selectionSpeechWithoutEngine = !controller.engine || controller.engine.state.status === "idle";
    report.selectionSpeechRealAudioClock = !!pronunciationOutput && pronunciationOutput.audio.currentSrc.startsWith("blob:");
    await captureSelection("word-pronunciation");
    await closeSelectionPopup();
    report.selectionSpeechHighlightDismissed = !contentWin.document.querySelector('.l4r-selection-word-highlight');
    const sentenceRequestsBefore = pronunciationRequests.length;
    holdNextSpeech = true;
    await dragSourceSelection(sourceAdapter, [selectedSentence]);
    await until(() => !!heldSpeech && pronunciationRequests.length > sentenceRequestsBefore, "Held standalone speech did not start");
    await closeSelectionPopup();
    report.selectionSpeechDismissAborts = heldSpeech!.signal.aborted;
    heldSpeech!.finish(silentFixture(heldSpeech!.sentence)); await Zotero.Promise.delay(80);
    report.selectionSpeechNoLatePlayback = !selectionPopup() && !pronunciationOutput.audio.getAttribute("src");
    // Disable translation while leaving pronunciation enabled, with an actual native selection.
    speechConfig.selectionTranslationEnabled = false; await saveConfig(speechConfig);
    await dragSourceSelection(sourceAdapter, [retrySentence], [retrySentence.tokens[1].id]);
    await until(() => selectionPopup()?.querySelector('.l4r-selection-pronunciation')?.getAttribute('data-status') === "playing", "Speech-only selection did not play with translation disabled");
    report.selectionSpeechIndependentOfTranslation = !!(selectionPopup()?.querySelector('.l4r-selection-translation') as HTMLElement)?.hidden
      && !!(selectionPopup()?.querySelector('.l4r-selection-analysis') as HTMLElement)?.hidden;
    await closeSelectionPopup();
    speechConfig.selectionTranslationEnabled = true; speechConfig.selectionLocalSpeech = true; await saveConfig(speechConfig);
    const pair = selectedSentence.tokens.slice(0, 2);
    const pairText = selectedSentence.text.slice(pair[0].start, pair[1].end);
    const beforePair = pronunciationRequests.length;
    await dragSourceSelection(sourceAdapter, [selectedSentence], pair.map(token => token.id));
    await until(() => selectionPopup()?.querySelector<HTMLElement>(".l4r-selection-pronunciation")?.dataset.status === "playing",
      "A two-word selection did not start with the configured provider");
    report.selectionPhraseUsesProvider = selectionPopup()?.dataset.kind === "word"
      && pronunciationRequests.length === beforePair + 1 && pronunciationRequests.at(-1)?.text === pairText
      && pronunciationRequests.at(-1)?.paragraphText === pairText && pronunciationReader.popup.voiceSource === "Fish Audio";
    await closeSelectionPopup();
    // Keep the real reader, request, fallback and cancellation paths. Substitute
    // only the voice environment so the fixture stays silent on every host.
    const client = pronunciationReader.speech, originalPronounce = client.pronounce;
    const localRequests: string[] = [];
    let localStops = 0;
    const device = {
      SpeechSynthesisUtterance: class { constructor(public text: string) {} },
      speechSynthesis: {
        getVoices: () => [{ localService: true, lang: "en-US" }],
        speak: (utterance: { text: string; onstart(): void }) => { localRequests.push(utterance.text); utterance.onstart(); },
        cancel: () => { localStops++; }
      }
    };
    const beforeFailure = pronunciationRequests.length;
    client.pronounce = (text: string, voice: unknown, update: unknown, tracking: object) =>
      originalPronounce.call(client, text, voice, update, { ...tracking, window: device });
    try {
      failNextSpeech = true;
      await dragSourceSelection(sourceAdapter, [retrySentence]);
      await until(() => localRequests.length === 1 && selectionPopup()?.querySelector<HTMLElement>(".l4r-selection-pronunciation")?.dataset.status === "playing"
        && selectionPopup()?.querySelector(".l4r-selection-translation")?.textContent?.includes("[模拟译文]") === true,
        "Failed sentence speech did not use the device and preserve translation");
      report.selectionSpeechFailureKeepsTranslation = pronunciationRequests.length === beforeFailure + 1
        && pronunciationRequests.at(-1)?.text === retrySentence.text && localRequests[0] === retrySentence.text
        && pronunciationReader.popup.voiceSource === "本机语音";
    } finally { client.pronounce = originalPronounce; }
    singlePointerClick(selectionPopup()!.querySelector<HTMLButtonElement>(".l4r-selection-speech-button")!);
    await until(() => pronunciationRequests.length === beforeFailure + 2
      && selectionPopup()?.querySelector<HTMLElement>(".l4r-selection-pronunciation")?.dataset.status === "playing",
      "Replay did not return to the recovered service");
    report.selectionReplayUsesProvider = pronunciationReader.popup.voiceSource === "Fish Audio"
      && localStops === 1 && localRequests.length === 1 && pronunciationRequests.at(-1)?.text === retrySentence.text;
    await closeSelectionPopup();
    await dragSourceSelection(sourceAdapter, selectedParagraph);
    await until(() => selectionPopup()?.querySelector('.l4r-selection-pronunciation')?.getAttribute('data-status') === "playing", "Standalone paragraph pronunciation did not play");
    report.selectionSpeechParagraphExactText = pronunciationRequests.at(-1)?.text === sourceAdapter.selection()?.text
      && pronunciationRequests.at(-1)?.paragraphText === pronunciationRequests.at(-1)?.text && !controller.engine;
    await until(() => !!contentWin.document.querySelector('.l4r-selection-word-highlight'), "Paragraph pronunciation has no first highlighted token");
    const firstHighlight = contentWin.document.querySelector('.l4r-selection-word-highlight')!.getAttribute("style"), firstAudioTime = pronunciationOutput.currentTime;
    await until(() => pronunciationOutput.currentTime > firstAudioTime + .08 && !!contentWin.document.querySelector('.l4r-selection-word-highlight')
      && contentWin.document.querySelector('.l4r-selection-word-highlight')!.getAttribute("style") !== firstHighlight,
    "Selection word highlighting did not follow the advancing audio clock");
    report.selectionSpeechHighlightFollowsClock = true;
    await captureSelection("paragraph-pronunciation"); await closeSelectionPopup();
    speechConfig.selectionLocalSpeech = false; await saveConfig(speechConfig);
    const speechRequestsBeforeReselect = pronunciationRequests.length; holdNextSpeech = true;
    await dragSourceSelection(sourceAdapter, [staleSentence]);
    await until(() => !!heldSpeech && pronunciationRequests.length > speechRequestsBeforeReselect
      && selectionPopup()?.dataset.placement === "visible", "Reselection speech fixture did not start");
    const replacedSpeech = heldSpeech!;
    // Reselect inside the existing source range, which the popup is positioned to avoid.
    const replacementWord = staleSentence.tokens[0];
    await dragSourceSelection(sourceAdapter, [staleSentence], [replacementWord.id]);
    await until(() => selectionPopup()?.querySelector('.l4r-selection-pronunciation')?.getAttribute('data-status') === "playing"
      && pronunciationRequests.at(-1)?.text === replacementWord.text, "Reselection did not play the latest word");
    const replacementAudioURL = pronunciationOutput.audio.getAttribute("src");
    replacedSpeech.finish(silentFixture(replacedSpeech.sentence)); await Zotero.Promise.delay(40);
    report.selectionSpeechReselectionAborts = replacedSpeech.signal.aborted && pronunciationOutput.audio.getAttribute("src") === replacementAudioURL;
    await closeSelectionPopup();
    const fragmentTokens = selectedSentence.tokens.slice(1).map(token => token.id), callsBeforeFragment = selectionAnalysisCalls;
    await dragSourceSelection(sourceAdapter, [selectedSentence], fragmentTokens);
    await until(() => selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes('没有完整句子') === true, "Partial sentence was not skipped");
    report.selectionHalfSentenceSkipped = selectionAnalysisCalls === callsBeforeFragment && selectionPopup()?.dataset.kind === "sentence";
    await closeSelectionPopup();
    speechConfig.selectionSpeechEnabled = false; await saveConfig(speechConfig);
    await checkpoint("integrated-native-mock-playback");
    const playButton = controller.controls.querySelector<HTMLButtonElement>('button[data-action="toggle"]')!;
    singlePointerClick(playButton);
    await until(() => controller.engine?.state.status === "playing", "One pointer click did not begin mock playback", 15_000);
    report.singlePointerClickStarted = true;
    await checkpoint("mock-audio-started");
    const engine = controller.engine;
    if (!engine || engine.state.status !== "playing") throw new Error("Native mock playback failed: " + controller.controls.textContent);
    report.selectionWarmsPlayback = engine.state.index === 0 && insightCallsBySentence.get(firstSentence.id) === firstInsightCallsBeforePlayback
      && !!engine.state.insight?.translation;
    report.defaultWordModePlayback = engine.state.glossMode === "word";
    report.parentLanguageResolved = (controller as any).baseVoice?.language === "en" && !(controller as any).baseVoice?.fallback;
    const status = (): string => engine.state.status;
    const clock = () => (engine as any).output.currentTime as number;
    const pdfApp = (controller.adapter!.window as any).PDFViewerApplication;
    const scaleBefore = pdfApp.pdfViewer.currentScale;
    const playingSpeechConfig = await loadConfig(); playingSpeechConfig.selectionSpeechEnabled = true; await saveConfig(playingSpeechConfig);
    const pronunciationBeforePlaying = pronunciationRequests.length;
    await dragSourceSelection(sourceAdapter, [selectedSentence], [selectedWord.id]); await Zotero.Promise.delay(130);
    report.selectionSpeechBlockedWhilePlaying = pronunciationRequests.length === pronunciationBeforePlaying && status() === "playing"
      && !selectionPopup()?.querySelector('.l4r-selection-pronunciation');
    await closeSelectionPopup(); playingSpeechConfig.selectionSpeechEnabled = false; await saveConfig(playingSpeechConfig);
    singlePointerClick(playButton); await until(() => status() === "paused", "One pointer click did not pause");
    report.singlePointerClickPaused = true;
    const pausedAt = clock(); await Zotero.Promise.delay(180);
    report.pauseClockStable = Math.abs(clock() - pausedAt) < 0.025;
    const pausedSpeechConfig = await loadConfig(); pausedSpeechConfig.selectionSpeechEnabled = true; await saveConfig(pausedSpeechConfig);
    const pronunciationBeforePaused = pronunciationRequests.length;
    await dragSourceSelection(sourceAdapter, [selectedSentence], [selectedWord.id]); await Zotero.Promise.delay(130);
    report.selectionSpeechBlockedWhilePaused = pronunciationRequests.length === pronunciationBeforePaused && status() === "paused"
      && !selectionPopup()?.querySelector('.l4r-selection-pronunciation');
    await closeSelectionPopup(); pausedSpeechConfig.selectionSpeechEnabled = false; await saveConfig(pausedSpeechConfig);
    contentWin.document.body.dispatchEvent(new contentWin.KeyboardEvent("keydown", Cu.cloneInto({ key: "®", code: "KeyR", altKey: true, bubbles: true, cancelable: true }, contentWin)));
    await until(() => status() === "playing", "Start shortcut did not resume mock playback");
    contentWin.document.body.dispatchEvent(new contentWin.KeyboardEvent("keydown", Cu.cloneInto({ key: "®", code: "KeyR", altKey: true, bubbles: true, cancelable: true }, contentWin)));
    await until(() => status() === "paused", "Start shortcut did not pause mock playback"); report.startShortcut = true;
    const translationButton = controller.controls.querySelector<HTMLButtonElement>('button[data-action="translate"]')!;
    singlePointerClick(translationButton); await until(() => engine.state.translationEnabled === false, "Single click did not turn translation off");
    report.translationOffDoesNotStop = status() === "paused" && !engine.state.insight && !!controller.adapter!.window.document.querySelector<HTMLElement>(".l4r-card")?.hidden;
    const countAfterOff = insightCalls; await Zotero.Promise.delay(40);
    report.translationOffStopsAnalysis = insightCalls === countAfterOff;
    await dragSourceSelection(sourceAdapter, [selectedSentence]);
    await until(() => !!selectionPopup()?.querySelector('.l4r-selection-translation')?.textContent?.includes("[模拟译文]")
      && !!selectionPopup()?.querySelector('.l4r-selection-analysis')?.textContent?.includes("[模拟成分]"), "Selection translation stopped when reading translation was turned off");
    report.selectionWorksWithReadingTranslationOff = engine.state.translationEnabled === false
      && selectionButton.getAttribute("aria-pressed") === "true" && !(await loadConfig()).translationEnabled;
    await closeSelectionPopup(); sourceAdapter.view.clearSelection();
    singlePointerClick(translationButton); await until(() => engine.state.translationEnabled === true && !!engine.state.insight, "Single click did not restore current insight");
    report.singlePointerTranslationToggle = true;
    singlePointerClick(selectionButton);
    await until(() => selectionButton.getAttribute("aria-pressed") === "false", "Selection translation did not disable during paused reading");
    await dragSourceSelection(sourceAdapter, [selectedSentence], [selectedWord.id]);
    await Zotero.Promise.delay(150);
    const independentlyDisabledConfig = await loadConfig();
    report.selectionOffKeepsReadingTranslation = !selectionPopup() && !!sourceAdapter.selection()?.text
      && engine.state.translationEnabled === true && !!engine.state.insight && status() === "paused"
      && independentlyDisabledConfig.translationEnabled && independentlyDisabledConfig.selectionTranslationEnabled === false;
    singlePointerClick(selectionButton);
    await until(() => selectionButton.getAttribute("aria-pressed") === "true", "Selection translation did not reenable during paused reading");
    sourceAdapter.view.clearSelection();
    const toolbarDoc = controller.controls.ownerDocument;
    report.navigationButtons = ["previous", "repeat", "next"].every(action => controller.controls.querySelector(`button[data-action="${action}"] svg`));
    report.svgControlsAccessible = [...controller.controls.querySelectorAll("button")].every(b => b.querySelector("svg") && b.getAttribute("aria-label") && b.title);
    report.toolbarWidth = controller.controls.getBoundingClientRect().width;
    const toolbarStyle = (node: Element) => toolbarDoc.defaultView!.getComputedStyle(node);
    const dragStyle = (node: Element): string => {
      const computed = toolbarStyle(node).getPropertyValue("-moz-window-dragging");
      if (computed) return computed;
      // Firefox 153 hides chrome-only properties from getComputedStyle. Inspect
      // the rules Gecko actually matched, rejecting missing or conflicting values.
      const rules = Zotero.getMainWindow().InspectorUtils.getMatchingCSSRules(node, "");
      const values = new Set<string>();
      for (const rule of rules) {
        const value = rule.style?.cssText.match(/(?:^|;)\s*-moz-window-dragging:\s*(drag|no-drag)\b/)?.[1];
        if (value) values.add(value);
      }
      return [...values].join(",");
    };
    const dragValues = [...new Set([controller.controls, ...controller.controls.querySelectorAll("*")]
      .filter(node => node.namespaceURI === "http://www.w3.org/1999/xhtml").map(dragStyle))];
    const row = dragStyle(toolbarDoc.querySelector(".toolbar")!);
    report.toolbarDragStyles = { controls: dragValues.join(","), row };
    report.toolbarControlsNoWindowDrag = dragValues.length === 1 && dragValues[0] === "no-drag";
    report.toolbarNativeRowDrags = row === "drag";
    const ringProbe = controller.controls.querySelector('button[data-action="follow"]') as HTMLButtonElement;
    singlePointerClick(ringProbe);
    await until(() => toolbarDoc.activeElement === ringProbe, "Toolbar pointer press did not focus the button");
    report.toolbarPointerFocusNoRing = !ringProbe.matches(":focus-visible");

    const readerToolbar = toolbarDoc.querySelector(".toolbar") as HTMLElement;
    const toolbarSplit = toolbarDoc.querySelector("#split-view,.split-view") as HTMLElement;
    const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const toolbarGeometry = () => {
      const controlsBox = controller.controls.getBoundingClientRect(), toolbarBox = readerToolbar.getBoundingClientRect();
      const nativeButtons = ([...readerToolbar.querySelectorAll("button,input")] as HTMLElement[]).filter(node => !controller.controls.contains(node));
      const collisions = nativeButtons.filter(node => overlaps(node.getBoundingClientRect(), controlsBox)).length;
      return { stacked: controller.toolbarLayout.stacked, controls: [controlsBox.left, controlsBox.top, controlsBox.right, controlsBox.bottom],
        toolbar: [toolbarBox.left, toolbarBox.right, toolbarBox.bottom], splitTop: toolbarSplit.getBoundingClientRect().top, collisions };
    };
    const toolbarWidthStyle = readerToolbar.style.width;
    const resizeToolbar = async (width: string, stacked: boolean, label: string) => {
      readerToolbar.style.width = width;
      await until(() => controller.toolbarLayout.stacked === stacked, label, 5000);
      await Zotero.Promise.delay(100);
      return toolbarGeometry();
    };
    const narrowToolbar = await resizeToolbar("760px", true, "Reader controls did not move below a full native toolbar");
    const wideToolbar = await resizeToolbar("2000px", false, "Reader controls did not return to a native toolbar with room");
    readerToolbar.style.width = toolbarWidthStyle; controller.toolbarLayout.schedule();
    await Zotero.Promise.delay(150);
    report.toolbarNarrowGeometry = narrowToolbar; report.toolbarWideGeometry = wideToolbar; report.toolbarActualGeometry = toolbarGeometry();
    report.toolbarWrapsWhenFull = narrowToolbar.stacked && narrowToolbar.collisions === 0
      && narrowToolbar.controls[1] >= narrowToolbar.toolbar[2] - 1 && narrowToolbar.controls[3] <= narrowToolbar.toolbar[2] + 40;
    report.toolbarNotchCompact = narrowToolbar.controls[2] - narrowToolbar.controls[0] < (narrowToolbar.toolbar[1] - narrowToolbar.toolbar[0]) * 0.75
      && narrowToolbar.toolbar[1] - narrowToolbar.controls[2] <= 8 && Math.abs(narrowToolbar.splitTop - narrowToolbar.toolbar[2]) <= 1;
    report.toolbarRestoresWhenRoomReturns = !wideToolbar.stacked && wideToolbar.collisions === 0
      && wideToolbar.controls[3] <= wideToolbar.toolbar[2] && Math.abs(wideToolbar.splitTop - wideToolbar.toolbar[2]) <= 1;
    const languageControl = controller.controls.querySelector<HTMLSelectElement>('.l4r-icon-select select');
    report.distinctLanguageIcon = !!languageControl && !!languageControl.previousElementSibling?.querySelector('path[d*="M21 12"]')
      && languageControl.getAttribute("aria-label")?.includes("语言");
    const navigate = async (key: string, target: number) => {
      const win = controller.adapter!.window as any;
      win.document.body.dispatchEvent(new win.KeyboardEvent("keydown", Cu.cloneInto({ key, bubbles: true, cancelable: true }, win)));
      const until = Date.now() + 3_000;
      while ((engine.state.index !== target || status() !== "playing") && Date.now() < until) await Zotero.Promise.delay(10);
      const ok = engine.state.index === target && status() === "playing";
      engine.pause(); return ok;
    };
    const nextWorks = await navigate("]", 1);
    const previousWorks = await navigate("[", 0);
    (engine as any).output.audio.currentTime = 0.25;
    const repeatWorks = await navigate("'", 0) && clock() < 0.12;
    singlePointerClick(controller.controls.querySelector<HTMLButtonElement>('button[data-action="next"]')!);
    await until(() => engine.state.index === 1 && status() === "playing", "One pointer click did not navigate forward"); engine.pause();
    singlePointerClick(controller.controls.querySelector<HTMLButtonElement>('button[data-action="previous"]')!);
    await until(() => engine.state.index === 0 && status() === "playing", "One pointer click did not navigate backward"); engine.pause();
    singlePointerClick(controller.controls.querySelector<HTMLButtonElement>('button[data-action="repeat"]')!);
    await until(() => engine.state.index === 0 && status() === "playing", "One pointer click did not repeat"); engine.pause();
    report.singlePointerNavigation = true;
    const win = controller.adapter!.window as any;
    const typing = win.document.createElement("input"); win.document.body.append(typing);
    typing.dispatchEvent(new win.KeyboardEvent("keydown", Cu.cloneInto({ key: "]", bubbles: true, cancelable: true }, win)));
    await Zotero.Promise.delay(30);
    report.shortcuts = nextWorks && previousWorks && repeatWorks && engine.state.index === 0 && status() === "paused";
    typing.remove();
    const target = controller.model!.sentences[1];
    const targetToken = target.tokens[0];
    const targetRect = controller.adapter!.screenRects(controller.adapter!.positions(target, [targetToken.id]))[0];
    const caret = win.document.caretPositionFromPoint(targetRect.left + 2, (targetRect.top + targetRect.bottom) / 2);
    if (!caret?.offsetNode) throw new Error("Native word target could not be selected");
    const clicked = caret.offsetNode.parentElement;
    const clickOptions = { bubbles: true, cancelable: true, button: 0, detail: 2, clientX: targetRect.left + 2, clientY: (targetRect.top + targetRect.bottom) / 2 };
    clicked.dispatchEvent(new win.MouseEvent("mousedown", Cu.cloneInto(clickOptions, win)));
    clicked.dispatchEvent(new win.PointerEvent("pointerup", Cu.cloneInto({ ...clickOptions, pointerType: "mouse" }, win)));
    const originalSelection = JSON.stringify(controller.adapter!.view.getSelectionPosition());
    clicked.dispatchEvent(new win.MouseEvent("dblclick", Cu.cloneInto(clickOptions, win)));
    await Zotero.Promise.delay(20);
    report.plainDoubleClickDoesNotJump = engine.state.index === 0 && status() === "paused";
    clicked.dispatchEvent(new win.PointerEvent("pointerdown", Cu.cloneInto({ ...clickOptions, detail: 1, ctrlKey: true, pointerType: "mouse" }, win)));
    await until(() => engine.state.index === 1 && status() === "paused", "Ctrl-left click did not source-map to the paused target sentence");
    report.ctrlClickSourceMapped = controller.adapter!.selectionIndex() === 1 && JSON.stringify(controller.adapter!.view.getSelectionPosition()) === originalSelection;
    controller.adapter!.view.clearSelection();
    await engine.jump(0); engine.pause();
    const canvasTarget = win.document.querySelector(".page .canvasWrapper") || win.document.querySelector(".page canvas");
    if (!canvasTarget) throw new Error("PDF canvas target missing");
    canvasTarget.dispatchEvent(new win.PointerEvent("pointerdown", Cu.cloneInto({ ...clickOptions, ctrlKey: true, pointerType: "mouse" }, win)));
    await until(() => engine.state.index === 1 && status() === "paused", "Ctrl-left canvas click without selection did not jump");
    report.ctrlClickCanvasWithoutSelection = !controller.adapter!.view.getSelectionPosition() && engine.state.index === 1;
    await engine.jump(0); engine.pause();
    win.document.body.dispatchEvent(new win.KeyboardEvent("keydown", Cu.cloneInto({ key: "Escape", bubbles: true, cancelable: true }, win)));
    report.escapeStopsAndClears = status() === "idle" && !!win.document.querySelector(".l4r-layer[hidden]");
    await controller.toggle(); engine.pause();
    const picker = controller.controls.querySelector("select")!;
    picker.focus();
    const toolbarWindow = toolbarDoc.defaultView as any;
    picker.dispatchEvent(new toolbarWindow.KeyboardEvent("keydown", Cu.cloneInto({ key: "Escape", bubbles: true, cancelable: true }, toolbarWindow)));
    report.escapeFromToolbarPicker = status() === "idle";
    await controller.toggle(); engine.pause();
    const mainWindow = Zotero.getMainWindow();
    mainWindow.dispatchEvent(new mainWindow.KeyboardEvent("keyup", Cu.cloneInto({ key: "Escape", bubbles: true, cancelable: true }, mainWindow)));
    report.escapeMainWindowKeyup = status() === "idle";
    await checkpoint("dynamic-split-reader-events");
    await controller.toggle(); engine.pause();
    const splitReader = Cu.waiveXrays(inner);
    splitReader.toggleVerticalSplit(true);
    await until(() => !!splitReader._secondaryView?._iframeWindow?.PDFViewerApplication?.pdfViewer?.getPageView(0)?.div?.querySelector(".canvasWrapper"), "Dynamic secondary PDF did not load", 10_000);
    const splitWin = Cu.waiveXrays(splitReader._secondaryView._iframeWindow);
    await until(() => (controller as any).keyWindows.has(splitWin) && (controller as any).contentWindows.has(splitWin), "Dynamic secondary PDF event listeners did not attach");
    const splitAdapter = new ZoteroAdapter(reader); await splitAdapter.load(); splitAdapter.useView(splitWin);
    await until(() => !!splitAdapter.view._pdfPages?.[0]?.chars?.length, "Secondary PDF native character data did not become ready", 5000);
    const splitRect = splitAdapter.screenRects(splitAdapter.positions(target, [targetToken.id]))[0];
    if (!splitRect) throw new Error("Secondary PDF has no source word rectangle");
    report.dynamicSplitDiagnostics = { viewport: [splitWin.innerWidth, splitWin.innerHeight], rect: splitRect,
      keysBound: (controller as any).keyWindows.has(splitWin), mouseBound: (controller as any).contentWindows.has(splitWin),
      state: status(), index: engine.state.index };
    splitWin.document.querySelector(".page .canvasWrapper").dispatchEvent(new splitWin.PointerEvent("pointerdown", Cu.cloneInto({ ...clickOptions, ctrlKey: true, pointerType: "mouse",
      clientX: splitRect.left + 2, clientY: (splitRect.top + splitRect.bottom) / 2 }, splitWin)));
    await until(() => engine.state.index === 1 && status() === "paused", "New secondary PDF did not receive Ctrl-left click");
    report.dynamicSplitCtrlClick = controller.adapter!.window === splitWin;
    splitWin.document.body.dispatchEvent(new splitWin.KeyboardEvent("keydown", Cu.cloneInto({ key: "Escape", bubbles: true, cancelable: true }, splitWin)));
    report.dynamicSplitEscape = status() === "idle";
    const speechBeforeSplitSelection = speechCalls;
    // Explicit PDF word-selection events also work when Gecko's synthetic
    // mousemove remains captured by the primary view during a split test.
    splitAdapter.view.clearSelection();
    const splitWordTarget = splitWin.document.elementFromPoint(splitRect.left + 2, (splitRect.top + splitRect.bottom) / 2);
    if (!splitWordTarget) throw new Error("Secondary PDF word has no pointer target");
    const splitWordClick = { bubbles: true, cancelable: true, button: 0, detail: 2,
      clientX: splitRect.left + 2, clientY: (splitRect.top + splitRect.bottom) / 2 };
    splitWordTarget.dispatchEvent(new splitWin.MouseEvent("mousedown", Cu.cloneInto(splitWordClick, splitWin)));
    splitWordTarget.dispatchEvent(new splitWin.PointerEvent("pointerup", Cu.cloneInto({ ...splitWordClick, pointerType: "mouse" }, splitWin)));
    try {
      await until(() => selectionPopup(splitWin)?.dataset.kind === "word"
        && !!selectionPopup(splitWin)?.querySelector('.l4r-selection-translation')?.textContent?.includes("[模拟词义]"), "Secondary PDF selection did not open its own translation popup");
    } catch (error) {
      const nativeSelection = splitAdapter.selection(splitWin);
      report.selectionSplitDiagnostics = {
        nativeRanges: splitAdapter.view._selectionRanges?.map((range: any) => ({ text: range.text, collapsed: range.collapsed, pageIndex: range.pageIndex, position: range.position })),
        mapped: nativeSelection && { text: nativeSelection.text, kind: nativeSelection.kind, anchor: nativeSelection.anchor, fragments: nativeSelection.fragments.map(fragment => ({ text: fragment.sentence.text, start: fragment.start, end: fragment.end })) },
        popup: selectionPopup(splitWin)?.textContent,
        primaryPopup: selectionPopup(win)?.textContent,
        selected: (controller as any).selected(),
        bound: (controller as any).selectionReader?.windows.has(splitWin),
        revision: (controller as any).selectionReader?.revision,
        nativeCharacters: splitAdapter.view._pdfPages?.[0]?.chars?.length,
        nativePointerDown: splitAdapter.view._pointerDownTriggered,
        nativeAction: splitAdapter.view.action?.type,
        contentPoint: splitWin.document.elementFromPoint(splitRect.left + 1, (splitRect.top + splitRect.bottom) / 2)?.outerHTML?.slice(0, 400)
      };
      throw error;
    }
    report.selectionSplitView = !selectionPopup(win) && speechCalls === speechBeforeSplitSelection
      && selectionPopup(splitWin)?.ownerDocument === splitWin.document;
    const splitWordBox = selectionPopup(splitWin)!.getBoundingClientRect();
    report.selectionSplitWordCompact = splitWordBox.width <= 240 && splitWordBox.height <= 160;
    report.selectionSplitAvoidsNativeToolbar = nativeToolbarGeometry("secondary-word", splitWin);
    await captureSelection("split-word", splitWin);
    const splitDocument = splitWin.document;
    splitReader.disableSplitView();
    await until(() => !splitReader._secondaryView, "Secondary PDF did not close");
    await until(() => !splitDocument.querySelector('.l4r-selection-root'), "Closing secondary PDF did not clean up selected-text popup");
    report.selectionSplitCleanup = true;
    await controller.toggle();
    await until(() => status() === "playing" && !!win.document.querySelector(".l4r-layer:not([hidden])"), "Closing secondary PDF did not restore the primary overlay");
    report.splitCloseRestoresPrimary = controller.adapter!.window === win;
    engine.pause(); controller.stop();
    win.document.body.dispatchEvent(new win.KeyboardEvent("keydown", Cu.cloneInto({ key: "r", altKey: true, bubbles: true, cancelable: true }, win)));
    await until(() => status() === "playing", "Start shortcut did not resume a stopped session");
    engine.pause();
    engine.tick();
    pdfApp.pdfViewer.currentScaleValue = String(scaleBefore * 1.2);
    await until(() => Math.abs(pdfApp.pdfViewer.currentScale - scaleBefore * 1.2) < 0.001, "PDF zoom did not apply");
    await Zotero.Promise.delay(120);
    const zoomWord = controller.adapter!.screenRects(controller.adapter!.positions(engine.state.sentence!, engine.state.tokenIds))[0];
    const zoomGloss = win.document.querySelector(".l4r-gloss") as HTMLElement;
    const zoomBox = zoomGloss.getBoundingClientRect();
    report.zoomRelocatesGloss = !zoomGloss.hidden && !!zoomWord && (zoomBox.bottom < zoomWord.top || zoomBox.top > zoomWord.bottom);
    pdfApp.pdfViewer.currentScaleValue = String(scaleBefore); await Zotero.Promise.delay(120);
    await engine.jump(0); engine.pause();
    const sample = controller.controls.querySelector("button")!;
    const colors = toolbarDoc.defaultView!.getComputedStyle(sample);
    const luminance = (color: string) => {
      const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(n => n / 255).map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    const a = luminance(colors.color), b = luminance(colors.backgroundColor);
    report.toolbarTheme = toolbarDoc.documentElement.getAttribute("data-color-scheme");
    report.darkColorScheme = toolbarDoc.defaultView!.matchMedia("(prefers-color-scheme: dark)").matches;
    report.themeMatchesRequested = report.darkColorScheme === (Services.prefs.getStringPref("extensions.listening4reading.sandboxTheme", "dark") === "dark");
    report.toolbarContrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    await engine.resume();
    report.rates = [];
    for (const rate of [0.75, 1, 1.5, 2]) {
      engine.setRate(rate); await Zotero.Promise.delay(60);
      (report.rates as unknown[]).push({ requested: rate, actual: (engine as any).output.audio.playbackRate });
    }
    engine.setRate(2);
    const seen = new Set<number>();
    let wordFrames = 0;
    let cardVisible = false;
    let wordRectsVerified = 0;
    let cardAvoidsCurrentSentence = true;
    let glossFrames = 0, glossAboveWordFrames = 0, glossBoundsValid = true;
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline && status() !== "complete" && status() !== "error") {
      seen.add(engine.state.index);
      if (engine.state.tokenIds.length && engine.state.sentence) {
        wordFrames++;
        const rectangles = controller.adapter!.screenRects(controller.adapter!.positions(engine.state.sentence, engine.state.tokenIds));
        if (rectangles.some(r => Number.isFinite(r.left) && r.right > r.left && r.bottom > r.top)) wordRectsVerified++;
      }
      const doc = controller.adapter!.window.document;
      const gloss = doc.querySelector('.l4r-word-gloss[data-current="true"]') as HTMLElement | null;
      if (gloss && !gloss.hidden && engine.state.sentence && engine.state.tokenIds.length) {
        const box = gloss.getBoundingClientRect(); glossFrames++;
        const words = controller.adapter!.screenRects(controller.adapter!.positions(engine.state.sentence, engine.state.tokenIds));
        if (words.some(r => box.bottom < r.top && box.right > r.left && box.left < r.right)) glossAboveWordFrames++;
        if (box.left < 0 || box.top < 0 || box.right > win.innerWidth || box.bottom > win.innerHeight
          || words.some(r => box.left < r.right && box.right > r.left && box.top < r.bottom && box.bottom > r.top)) glossBoundsValid = false;
      }
      const card = doc.querySelector(".l4r-card") as HTMLElement | null;
      if (card && !card.hidden && card.getBoundingClientRect().height > 20) {
        cardVisible = true;
        const box = card.getBoundingClientRect();
        const sentenceRects = controller.adapter!.screenRects(controller.adapter!.positions(engine.state.sentence!));
        if (sentenceRects.some(r => r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top)) cardAvoidsCurrentSentence = false;
      }
      await Zotero.Promise.delay(35);
    }
    report.mockSentencesTraversed = seen.size;
    report.mockPlaybackStatus = engine.state.status;
    report.wordFrames = wordFrames;
    report.wordRectsVerified = wordRectsVerified;
    report.cardVisible = cardVisible;
    report.cardAvoidsCurrentSentence = cardAvoidsCurrentSentence;
    report.glossFrames = glossFrames; report.glossAboveWordFrames = glossAboveWordFrames; report.glossBoundsValid = glossBoundsValid;
    report.bufferingMetrics = engine.metrics;
    report.noFloatingButtons = controller.adapter!.window.document.querySelectorAll(".l4r-layer button").length === 0;
    report.translationOnlyCard = controller.adapter!.window.document.querySelectorAll(".l4r-card>*").length === 1
      && !!controller.adapter!.window.document.querySelector(".l4r-card>.l4r-translation")
      && !controller.adapter!.window.document.querySelector(".l4r-caption,.l4r-warning,.l4r-term");
    await checkpoint("native-realtime-loopback-protocol");
    const realtimeURL = Services.prefs.getStringPref("extensions.listening4reading.sandboxRealtimeURL", "");
    if (new URL(realtimeURL).hostname !== "127.0.0.1" || new URL(realtimeURL).protocol !== "http:") throw new Error("Native Realtime fixture must be loopback-only");
    const realtimeProfile = defaultConfig().speechProfiles[0];
    Object.assign(realtimeProfile, { protocol: "openai-realtime", baseUrl: realtimeURL, key: "sandbox-realtime-dummy", model: "isolated-mock", voices: { en: { voiceId: "coral", repeatVoiceIds: [] } } });
    const realtimeClip = await realtimeSpeech(controller.model!.sentences[0], realtimeProfile, resolveVoice(realtimeProfile, "en"), new AbortController().signal);
    report.nativeRealtimeLoopback = realtimeClip.audio.type === "audio/wav" && realtimeClip.audio.size > 44 && realtimeClip.granularity === "none" && !realtimeClip.timings.length;
    report.nativeRealtimeExternalServiceTested = false;
    await checkpoint("native-translation-loopback-stream");
    const nativeStreamTarget = controller.model!.sentences[0];
    const streamTarget = { ...nativeStreamTarget, paragraphText: "Earlier context. ".repeat(600) + nativeStreamTarget.text + " Later context.".repeat(600), paragraphStart: "Earlier context. ".repeat(600).length };
    const translationConfig = { baseUrl: realtimeURL, key: "sandbox-translation-stream", model: "isolated-stream", targetLanguage: "en" };
    const streamController = new AbortController();
    let streamComplete = false, streamProgress: SentenceInsight | undefined;
    const streamed = analyze(streamTarget, translationConfig, streamController.signal, undefined, 1, value => { streamProgress = value; })
      .then(value => { streamComplete = true; return value; });
    // The loopback server withholds all glossary bytes until this client releases the gate.
    // Seeing the translation here proves Gecko is consuming the HTTP stream before EOF.
    try {
      await until(() => !!streamProgress?.translation, "Gecko did not expose the complete streamed translation before the glossary tail");
      report.nativeTranslationBeforeGloss = !streamComplete && streamProgress!.translation.includes("完整句译文已到达") && streamProgress!.glosses.length === 0;
      report.nativeTranslationContextChars = contextualWindow(streamTarget).text.length;
      await fetch(realtimeURL + "/l4r-test/release-translation", { method: "POST", headers: { Authorization: "Bearer sandbox-translation-stream" }, signal: streamController.signal });
      const streamResult = await streamed;
      report.nativeTranslationTargetLanguage = true; // Loopback contract rejects requests without targetLanguage=en.
      report.nativeTranslationGlossIdentity = streamResult.glosses[0]?.tokenIds[0] === nativeStreamTarget.tokens[0]?.id && streamResult.glosses[0]?.meaning === "[模拟词义]";
    } finally { streamController.abort(); void streamed.catch(() => {}); }
    report.nativeTranslationExternalServiceTested = false;
    report.pdfScaleUnchanged = pdfApp.pdfViewer.currentScale === scaleBefore;
    report.sourceUnchanged = JSON.stringify(sdt.structure) === before;
    report.nativeReadAloudActive = inner._readAloudManager?.active ?? false;
    report.liveServicesTested = false;
    report.audioFixture = "synthetic silent WAV and synthetic timings; not real Fish speech";
    await checkpoint("native-preferences-and-voice-discovery");
    const preferences = await openTestPreferences();
    const voiceDeadline = Date.now() + 3_000;
    while (!preferences.document.querySelector('select[data-language="en"] option[value="test-official-voice"]') && Date.now() < voiceDeadline) await Zotero.Promise.delay(25);
    report.settingsPaneReady = !!preferences.document.querySelector("#l4r-preferences");
    report.settingsTabs = preferences.document.querySelectorAll('[role="tab"]').length === 3
      && preferences.document.querySelectorAll('[role="tabpanel"]:not([hidden])').length === 1;
    report.noRandomCandidateLists = !preferences.document.querySelector('select[multiple]') && preferences.document.querySelector('#l4r-random-repeat')?.checked;
    report.autoVoiceDiscovery = catalogCalls === 2 && ["en", "zh"].every(language => ["test-official-voice", "test-own-voice"].every(id =>
      preferences.document.querySelector(`select[data-language="${language}"] option[value="${id}"]`)));
    report.credentialsMasked = preferences.document.querySelectorAll('.l4r-settings input[type="password"]').length === 2
      && [...preferences.document.querySelectorAll('.l4r-settings input[type="password"]')].every((input: any) => !input.value);
    report.customShortcutFields = preferences.document.querySelectorAll("input[data-action]").length === 5;
    report.speechProtocols = preferences.document.querySelectorAll("#l4r-speech-protocol option").length === 4;
    const settingsDoc = preferences.document, saveState = settingsDoc.querySelector("#l4r-save-state") as HTMLElement;
    const noFooter = !settingsDoc.querySelector(".l4r-settings footer,#l4r-undo,#l4r-redo") && saveState.hidden && !saveState.textContent;
    const clean = () => saveState.dataset.state === "saved";
    const waitForSave = async () => { await until(clean, "Settings did not autosave"); };
    report.autosaveInitiallyClean = clean() && noFooter && !settingsDoc.querySelector("#l4r-save");
    const speechExclusionField = settingsDoc.querySelector("#l4r-selection-speech-excluded-languages") as HTMLInputElement | null;
    report.selectionSpeechExclusionField = speechExclusionField?.value === "zh" && !speechExclusionField.closest("details");
    const captureSettings = async (page: "reading" | "translation") => { try {
      const readingTab = settingsDoc.querySelector('[role="tab"][aria-controls="l4r-panel-2"], #l4r-tab-2') as HTMLElement | null;
      if (page === "reading") readingTab?.click();
      await Zotero.Promise.delay(150);
      const prefsGlobal = Cu.unwaiveXrays(preferences).browsingContext?.currentWindowGlobal;
      if (prefsGlobal?.drawSnapshot) {
        const shot = await prefsGlobal.drawSnapshot(null, 1, "rgb(255,255,255)");
        const chromeDoc = Zotero.getMainWindow().document, canvas = chromeDoc.createElementNS("http://www.w3.org/1999/xhtml", "canvas") as HTMLCanvasElement;
        canvas.width = shot.width; canvas.height = shot.height; canvas.getContext("2d")!.drawImage(shot, 0, 0); shot.close();
        const bytes = Uint8Array.from(Zotero.getMainWindow().atob(canvas.toDataURL("image/png").split(",")[1]), (c: string) => c.charCodeAt(0));
        const output = PathUtils.join(root, "settings-" + page + ".png");
        await IOUtils.write(output, bytes);
        if (page === "reading") report.settingsReadingScreenshot = output;
        else report.settingsTranslationScreenshot = output;
      }
    } catch (error) { report.settingsScreenshotError = String(error); } };
    await captureSettings("reading");
    (settingsDoc.querySelector("#l4r-tab-0") as HTMLElement | null)?.click(); await Zotero.Promise.delay(50);
    report.noSaveExplanation = !/修改后保存生效|密钥仅存本机|密钥仅保存本机/.test(settingsDoc.querySelector("footer")?.textContent || "");
    const speechName = settingsDoc.querySelector("#l4r-speech-name") as HTMLInputElement;
    const translationName = settingsDoc.querySelector("#l4r-translation-name") as HTMLInputElement;
    report.profileNamesOutsideAdvanced = !!speechName && !!translationName && !speechName.closest("details") && !translationName.closest("details");
    const settingsRoot = settingsDoc.querySelector(".l4r-settings") as HTMLElement;
    const pageIcon = settingsDoc.querySelector(".l4r-heading img") as HTMLImageElement;
    const liveTitles = [...settingsDoc.querySelectorAll("#l4r-preferences h1")].filter((el: Element) => el.getBoundingClientRect().height > 0);
    const header = settingsRoot.querySelector("header")!.getBoundingClientRect();
    const badge = pageIcon.getBoundingClientRect();
    report.settingsHeaderAligned = badge.width === 40 && badge.height === 40
      && Math.abs(liveTitles[0].getBoundingClientRect().left - badge.right - 12) < 1
      && (header.width < 540 || Math.abs(header.height - 44) < 1);
    report.settingsLayout = liveTitles.length === 1 && pageIcon.getBoundingClientRect().width === 40
      && settingsRoot.scrollWidth <= settingsRoot.clientWidth + 1
      && settingsRoot.querySelectorAll('input[role="switch"]').length === 10
      && ["translation-enabled", "selection-translation-enabled", "smooth-playback", "random-repeat",
        "consent", "selection-speech-enabled", "selection-local-speech", "selection-dictionary", "dictionary-dark-mode", "expand-dictionary-audio"].every(
          name => settingsRoot.querySelector("#l4r-" + name)?.getAttribute("role") === "switch");
    const settingsLanguage = settingsDoc.querySelector("#l4r-settings-language") as HTMLSelectElement;
    const originalLocale = settingsLanguage.value;
    const setLocale = (value: string) => {
      settingsLanguage.value = value;
      settingsLanguage.dispatchEvent(new preferences.Event("change", Cu.cloneInto({ bubbles: true }, preferences)));
    };
    const originalName = speechName.value;
    speechName.value = originalName + " renamed"; speechName.dispatchEvent(new preferences.Event("input", Cu.cloneInto({ bubbles: true }, preferences)));
    report.pendingOnEdit = !clean() && settingsDoc.querySelector("#l4r-speech-profile")?.selectedOptions[0]?.textContent === speechName.value;
    setLocale("en-US");
    const hasLocaleLabel = (name: string) => settingsLanguage.getAttribute("aria-label") === name
      && settingsLanguage.parentElement?.querySelector("span")?.textContent === name;
    const english = settingsRoot.lang === "en-US" && hasLocaleLabel("Interface language")
      && settingsDoc.querySelector("#l4r-dictionary-check")?.textContent === "Recheck" && settingsDoc.querySelector("#l4r-tab-0")?.textContent === "Speech";
    setLocale("zh-CN");
    report.settingsLanguagePreview = english && settingsRoot.lang === "zh-CN" && hasLocaleLabel("界面语言")
      && settingsDoc.querySelector("#l4r-dictionary-check")?.textContent === "重新检测"
      && speechName === settingsDoc.querySelector("#l4r-speech-name") && speechName.value === originalName + " renamed";
    setLocale(originalLocale);
    speechName.value = originalName; speechName.dispatchEvent(new preferences.Event("input", Cu.cloneInto({ bubbles: true }, preferences)));
    report.cleanAfterRevert = clean();
    singlePointerClick(settingsDoc.querySelector('[data-action="refresh-speech-models"]'));
    await until(() => !!settingsDoc.querySelector('#l4r-speech-model-catalog button[role="option"][data-value="s2.1-pro-free"]'), "Fish model directory did not populate its listbox");
    const speechModels = settingsDoc.querySelector("#l4r-speech-model-catalog") as HTMLDivElement;
    const speechModel = settingsDoc.querySelector("#l4r-speech-model") as HTMLInputElement, originalSpeechModel = speechModel.value;
    report.catalogRefreshKeepsClean = clean() && speechModel.value === originalSpeechModel;
    const doublePointerClick = (input: HTMLInputElement) => {
      input.scrollIntoView(Cu.cloneInto({ block: "nearest", inline: "nearest" }, preferences));
      const box = input.getBoundingClientRect();
      for (const count of [1, 2]) {
        mouseEvent(preferences, "mousedown", box.left + box.width / 2, box.top + box.height / 2, count);
        mouseEvent(preferences, "mouseup", box.left + box.width / 2, box.top + box.height / 2, count);
      }
    };
    const emitInput = (input: HTMLInputElement) => input.dispatchEvent(new preferences.Event("input", Cu.cloneInto({ bubbles: true }, preferences)));
    const emitKey = (input: HTMLInputElement, key: string) => input.dispatchEvent(new preferences.KeyboardEvent("keydown", Cu.cloneInto({ key, bubbles: true, cancelable: true }, preferences)));
    const chooseNativeModel = async (input: HTMLInputElement, list: HTMLDivElement, value: string) => {
      singlePointerClick(input);
      await until(() => !list.hidden && input.getAttribute("aria-expanded") === "true", "Single click did not open the model list");
      const option = [...list.querySelectorAll<HTMLButtonElement>('button[role="option"]')].find(button => button.dataset.value === value);
      if (!option) throw new Error("Model list option missing");
      singlePointerClick(option);
      await until(() => list.hidden && input.getAttribute("aria-expanded") === "false" && input.value === value, "Model selection did not fill and close the list");
    };
    await until(() => !settingsDoc.querySelector('[data-action="refresh-speech-models"]').disabled, "Speech model refresh did not settle");
    await chooseNativeModel(speechModel, speechModels, "s2.1-pro-free"); report.nativeSpeechModelMenuOpened = true;
    await waitForSave();
    report.speechNativeModelSelection = speechModels.getAttribute("role") === "listbox" && speechModel.value === "s2.1-pro-free"
      && (await loadConfig()).speechProfiles[0].model === speechModel.value;
    speechModel.value = originalSpeechModel; emitInput(speechModel); await waitForSave();
    doublePointerClick(speechModel);
    await until(() => !speechModel.readOnly, "Double click did not enter speech model editing");
    speechModel.value = "isolated-manual-speech"; emitInput(speechModel);
    report.speechDoubleClickEdits = !clean();
    emitKey(speechModel, "Escape");
    report.speechEditingCancelRestoresClean = speechModel.readOnly && speechModel.value === originalSpeechModel && clean();
    singlePointerClick(settingsDoc.querySelector("#l4r-tab-1"));
    singlePointerClick(settingsDoc.querySelector('[data-action="refresh-translation-models"]'));
    await until(() => !!settingsDoc.querySelector('#l4r-translation-model-catalog button[role="option"][data-value="fast-translation"]'), "Translation model directory did not populate its listbox");
    const translationModels = settingsDoc.querySelector("#l4r-translation-model-catalog") as HTMLDivElement;
    const translationModel = settingsDoc.querySelector("#l4r-translation-model") as HTMLInputElement, originalTranslationModel = translationModel.value;
    await until(() => !settingsDoc.querySelector('[data-action="refresh-translation-models"]').disabled, "Translation model refresh did not settle");
    await chooseNativeModel(translationModel, translationModels, "fast-translation"); report.nativeTranslationModelMenuOpened = true;
    await waitForSave();
    report.translationNativeModelSelection = translationModels.getAttribute("role") === "listbox" && translationModel.value === "fast-translation"
      && (await loadConfig()).translationProfiles[0].model === translationModel.value;
    translationModel.value = originalTranslationModel; translationModel.dispatchEvent(new preferences.Event("input", Cu.cloneInto({ bubbles: true }, preferences)));
    await waitForSave();
    report.modelsUndoRestoresClean = clean() && !settingsDoc.querySelector("datalist");
    translationModel.focus(); emitKey(translationModel, "F2");
    report.translationF2Edits = !translationModel.readOnly;
    translationModel.value = "isolated-manual-translation"; emitInput(translationModel); emitKey(translationModel, "Escape");
    report.translationEditingCancelRestoresClean = translationModel.readOnly && translationModel.value === originalTranslationModel && clean();
    const targetLanguage = settingsDoc.querySelector("#l4r-translation-target-language") as HTMLInputElement;
    const excludedLanguages = settingsDoc.querySelector("#l4r-translation-excluded-languages") as HTMLInputElement;
    report.translationLanguageFieldsVisible = !!targetLanguage && !!excludedLanguages && !targetLanguage.closest("details") && !excludedLanguages.closest("details");
    targetLanguage.value = "ja"; targetLanguage.dispatchEvent(new preferences.Event("input", Cu.cloneInto({ bubbles: true }, preferences)));
    report.translationLanguageEditMarksDirty = !clean();
    targetLanguage.value = "zh"; targetLanguage.dispatchEvent(new preferences.Event("input", Cu.cloneInto({ bubbles: true }, preferences)));
    report.translationLanguageUndoRestoresClean = clean();
    const glossMode = settingsDoc.querySelector("#l4r-translation-gloss-mode") as HTMLSelectElement;
    const preferred = settingsDoc.querySelector("#l4r-preferred-phrases") as HTMLInputElement;
    const smooth = settingsDoc.querySelector("#l4r-smooth-playback") as HTMLInputElement;
    report.glossModeDefaultsToWord = glossMode.value === "word" && preferred.parentElement?.hidden;
    report.smoothPlaybackDefault = smooth.checked && !!settingsDoc.querySelector("#l4r-smooth-playback-help");
    smooth.click(); await waitForSave();
    report.strictWaitSaved = !smooth.checked && (await loadConfig()).smoothPlayback === false;
    smooth.click(); await waitForSave();
    targetLanguage.value = ""; excludedLanguages.value = ""; emitInput(targetLanguage); emitInput(excludedLanguages);
    report.blankLanguageDefaultsKeepClean = clean();
    glossMode.value = "phrase"; glossMode.dispatchEvent(new preferences.Event("change", Cu.cloneInto({ bubbles: true }, preferences)));
    report.phraseModeMarksDirty = !clean() && !preferred.parentElement?.hidden;
    await waitForSave();
    preferred.value = "Slip deficit, fault gouge"; emitInput(preferred);
    await waitForSave(); await captureSettings("translation");
    await chooseNativeModel(translationModel, translationModels, "fast-translation");
    report.pluginIconLoaded = !!settingsDoc.querySelector('.l4r-heading img')?.complete && settingsDoc.querySelector('.l4r-heading img')?.naturalWidth > 0
      && settingsDoc.querySelector('.l4r-heading img')?.src.endsWith("/content/icon.svg");
    const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const addon = await AddonManager.getAddonByID("listening4reading@local");
    report.addonVersion = addon?.version;
    report.pluginBrandingVisible = addon?.name === "Zotero EchoRead" && addon?.version === Services.prefs.getStringPref("extensions.listening4reading.sandboxExpectedVersion")
      && settingsDoc.querySelector(".l4r-heading h1")?.textContent === "Zotero EchoRead";
    report.pluginAuthorVisible = addon?.creator?.name === "pasiooooo";
    report.pluginRepositoryVisible = addon?.homepageURL === "https://github.com/pasiooooo/zotero-echoRead";
    singlePointerClick(settingsDoc.querySelector("#l4r-tab-0"));
    await chooseNativeModel(speechModel, speechModels, "s2.1-pro-free");
    await until(() => !!preferences.document.querySelector('select[data-language="fr"]'), "Library language metadata was not discovered");
    report.libraryLanguagesDiscovered = true;
    preferences.document.querySelector('select[data-language="en"]').value = "test-official-voice";
    preferences.document.querySelector('select[data-language="zh"]').value = "test-own-voice";
    const copy = settingsDoc.querySelector("#l4r-panel-0 button[data-icon=copy]") as HTMLButtonElement;
    copy.click(); await Zotero.Promise.delay(50);
    const toggleShortcut = preferences.document.querySelector('input[data-action="toggle"]') as HTMLInputElement;
    toggleShortcut.dispatchEvent(new preferences.KeyboardEvent("keydown", Cu.cloneInto({ key: "q", altKey: true, bubbles: true, cancelable: true }, preferences)));
    await waitForSave();
    const hostChinese = /^zh(?:[-_]|$)/i.test(Zotero.locale);
    const automatic = (hostChinese ? zh : en).description.message;
    const override = (hostChinese ? en : zh).description.message;
    setLocale(hostChinese ? "en-US" : "zh-CN");
    report.descriptionIgnoresDraft = addon.description === automatic;
    await waitForSave();
    const savedUntil = Date.now() + 3_000; let persisted = await loadConfig();
    while (persisted.speechProfiles.length !== 2 && Date.now() < savedUntil) { await Zotero.Promise.delay(25); persisted = await loadConfig(); }
    report.profileCopyWithoutKey = persisted.speechProfiles.length === 2 && !persisted.speechProfiles[1].key && persisted.speechProfiles[0].key === "sandbox-dummy-fish";
    report.languageVoicesSaved = persisted.speechProfiles[0].voices.en.voiceId === "test-official-voice" && persisted.speechProfiles[0].voices.zh.voiceId === "test-own-voice";
    report.customShortcutSaved = persisted.shortcuts.toggle === "Alt+q";
    report.translationLanguagesSaved = persisted.translationProfiles[0].targetLanguage === "zh"
      && JSON.stringify(persisted.translationProfiles[0].excludedLanguages) === '["zh"]';
    report.blankLanguageDefaultsSaved = report.translationLanguagesSaved;
    report.phraseModeSaved = persisted.translationProfiles[0].glossMode === "phrase";
    report.smoothPlaybackRestored = persisted.smoothPlayback === true;
    report.preferredPhrasesSaved = persisted.translationProfiles[0].preferredPhrases?.join(",") === "slip deficit,fault gouge";
    report.modelSelectionsSaved = persisted.speechProfiles[0].model === "s2.1-pro-free" && persisted.translationProfiles[0].model === "fast-translation";
    report.cleanAfterAutosave = clean();
    report.descriptionFollowsAutosave = (await AddonManager.getAddonByID(addon.id)).description === override;
    const historyKey = async (shiftKey: boolean) => {
      settingsLanguage.dispatchEvent(new preferences.KeyboardEvent("keydown", Cu.cloneInto(
        { key: "z", ctrlKey: true, shiftKey, bubbles: true, cancelable: true }, preferences)));
      await waitForSave();
      return loadConfig();
    };
    const undone = await historyKey(false);
    report.keyboardUndo = settingsLanguage.value === originalLocale && (undone.settingsLanguage ?? "auto") === originalLocale
      && addon.description === automatic && undone.shortcuts.toggle === "Alt+q";
    const redone = await historyKey(true);
    report.keyboardRedo = redone.settingsLanguage === (hostChinese ? "en-US" : "zh-CN") && addon.description === override;
    report.dictionarySettings = !!settingsRoot.querySelector("#l4r-dictionary-mdict")
      && !!(settingsRoot.querySelector("#l4r-expand-dictionary-audio") as HTMLInputElement)?.checked
      && !!(settingsRoot.querySelector("#l4r-dictionary-dark-mode") as HTMLInputElement)?.checked
      && !!settingsRoot.querySelector("#l4r-selection-dictionary") && !!settingsRoot.querySelector("#l4r-dictionary-status")
      && !!settingsRoot.querySelector("#l4r-dictionary-folder") && !!settingsRoot.querySelector("#l4r-dictionary-accent");
    persisted.settingsLanguage = "auto";
    persisted.activeSpeechProfileId = persisted.speechProfiles[0].id; persisted.shortcuts.toggle = "Alt+R"; await saveConfig(persisted);
    report.descriptionFollowsHost = addon.description === automatic;
    preferences.close();
    await checkpoint("excluded-language-native-playback");
    parent.setField("language", "Chinese"); await parent.saveTx(); controller.settingsChanged(); (controller as any).restartIndex = 0;
    await until(() => translationButton.disabled && translationButton.getAttribute("aria-pressed") === "false", "Excluded language did not disable the document translation control");
    report.selectionExcludedLanguageControl = selectionButton.disabled && selectionButton.getAttribute("aria-pressed") === "false";
    const insightsBeforeExcluded = insightCalls, speechBeforeExcluded = speechCalls;
    await controller.toggle();
    await until(() => !!controller.engine && controller.engine.state.status === "playing" && controller.engine.state.index >= 2, "Excluded-language listening did not continue through sentences");
    report.excludedLanguageKeepsSpeech = speechCalls > speechBeforeExcluded && controller.engine!.state.translationEnabled === false;
    report.excludedLanguageSkipsAllAnalysis = insightCalls === insightsBeforeExcluded;
    report.excludedLanguageHidesTranslations = !controller.adapter!.window.document.querySelector('.l4r-card:not([hidden]),.l4r-word-gloss:not([hidden])');
    report.excludedLanguageKeepsGlobalSetting = (await loadConfig()).translationEnabled;
    controller.stop();
    const languagePicker = controller.controls.querySelector('select[aria-label^="文献语言"]') as HTMLSelectElement;
    languagePicker.value = "en"; languagePicker.dispatchEvent(new toolbarDoc.defaultView!.Event("change", Cu.cloneInto({ bubbles: true }, toolbarDoc.defaultView)));
    await until(() => !translationButton.disabled && translationButton.getAttribute("aria-pressed") === "true", "Document language override did not restore translation availability");
    await controller.toggle();
    report.languageOverrideRestoresTranslation = controller.engine?.state.translationEnabled === true && insightCalls > insightsBeforeExcluded;
    report.phraseModeReachesPlayback = controller.engine?.state.glossMode === "phrase";
    await controller.engine!.jump(1); controller.engine!.pause();
    const phraseClip = (controller.engine as any).clip as SpeechClip;
    (controller.engine as any).output.audio.currentTime = phraseClip.timings[0].start + 0.001; controller.engine!.tick();
    await until(() => {
      const gloss = controller.adapter!.window.document.querySelector<HTMLElement>(".l4r-gloss");
      return !!gloss && !gloss.hidden && gloss.textContent === "[模拟词组义]";
    }, "The semantic phrase gloss did not render after the queued animation frame");
    const phraseGloss = controller.adapter!.window.document.querySelector<HTMLElement>(".l4r-gloss");
    report.semanticPhraseGlossShown = !!phraseGloss && !phraseGloss.hidden && phraseGloss.textContent === "[模拟词组义]"
      && !!phraseGloss.dataset.phrase && !!controller.adapter!.window.document.querySelector(".l4r-phrase-mark")
      && controller.engine!.state.tokenIds.length === 1;
    controller.stop();
    await checkpoint("two-column-and-cross-page-fixture");
    singlePointerClick(selectionButton);
    await until(() => selectionButton.getAttribute("aria-pressed") === "false", "Selection preference did not turn off before opening another reader");
    const layoutItem = await Zotero.Attachments.importFromFile({ file: PathUtils.join(root, "layout-fixture.pdf"), libraryID: Zotero.Libraries.userLibraryID });
    const layoutReader = await Zotero.Reader.open(layoutItem.id);
    const layoutController = await waitForController(layoutReader);
    const layoutSelectionButton = layoutController.controls.querySelector<HTMLButtonElement>('button[data-action="selection-translate"]');
    if (!layoutSelectionButton) throw new Error("New reader omitted independent selection translation control");
    await until(() => layoutSelectionButton.getAttribute("aria-pressed") === "false", "New reader did not load persisted disabled selection preference");
    report.selectionTogglePersistsNewController = !!layoutSelectionButton.querySelector("svg")
      && (await loadConfig()).selectionTranslationEnabled === false;
    singlePointerClick(layoutSelectionButton);
    await until(() => layoutSelectionButton.getAttribute("aria-pressed") === "true" && selectionButton.getAttribute("aria-pressed") === "true", "Selection preference did not update both reader controllers");
    report.selectionToggleUpdatesAllControllers = (await loadConfig()).selectionTranslationEnabled === true;
    const layoutAdapter = new ZoteroAdapter(layoutReader);
    const layoutModel = await layoutAdapter.load();
    report.tabSelectionClearsState = status() === "idle";
    const locate = (marker: string) => {
      const sentence = layoutModel.sentences.find(s => s.text.includes(marker));
      const token = sentence?.tokens.find(t => t.text === marker);
      return sentence && token ? layoutAdapter.positions(sentence, [token.id]).flatMap(p => p.rects) : [];
    };
    const left = locate("leftcolumnmarker");
    const right = locate("rightcolumnmarker");
    const boundary = layoutModel.sentences.find(s => s.text.includes("crosspageboundarymarker"));
    const crossPage = !!boundary && (boundary.paragraphText.includes("with independent evidence") || !boundary.contextComplete);
    report.layout = {
      leftColumnLocated: left.some(r => r[0] < 300 && r[2] < 300),
      rightColumnLocated: right.some(r => r[0] >= 300),
      boundedWordRects: [...left, ...right].every(r => r[2] - r[0] < 150),
      crossPageLinkedOrFlagged: crossPage,
      crossPageMode: boundary?.paragraphText.includes("with independent evidence") ? "native-chain" : "incomplete-context-flagged"
    };
    const restartDoc = layoutReader._iframeWindow.document as Document;
    await stopPlugin();
    report.descriptionRemovedOnStop = !Object.hasOwn(addon, "description");
    report.toolbarShutdownCleansSection = !restartDoc.querySelector(".l4r-controls") && !restartDoc.querySelector(".toolbar .custom-sections .section:empty");
    await startPlugin();
    await until(() => getControllers().some(c => c.reader === layoutReader), "Controls did not mount in the already open reader");
    const reopened = getControllers().find(c => c.reader === layoutReader)!;
    const restartToolbar = restartDoc.querySelector(".toolbar") as HTMLElement, appearanceButton = restartDoc.querySelector("#appearance") as HTMLElement;
    restartToolbar.style.width = "2000px"; reopened.toolbarLayout.schedule();
    await until(() => !reopened.toolbarLayout.stacked && reopened.controls.getBoundingClientRect().width > 0, "Controls did not stay inline in a wide toolbar", 5000);
    await Zotero.Promise.delay(100);
    report.toolbarStartupGeometry = { controlsRight: reopened.controls.getBoundingClientRect().right, appearanceLeft: appearanceButton.getBoundingClientRect().left };
    report.toolbarStartupBeforeNativeButtons = !!reopened.controls.closest(".custom-sections")
      && reopened.controls.getBoundingClientRect().right <= appearanceButton.getBoundingClientRect().left;
    restartToolbar.style.width = "";
    await checkpoint("smooth-playback-clock");
    await checkSmoothPlayback((layoutReader._window || Zotero.getMainWindow()).document, report);
    const layoutPassed = Object.values(report.layout as Record<string, unknown>).every(value => value !== false);
    report.passed = !!position?.rects?.length && !report.nativeReadAloudActive && report.sourceUnchanged
      && report.pauseClockStable && seen.size >= 20 && wordFrames > 0 && wordRectsVerified > 0 && cardVisible && cardAvoidsCurrentSentence
      && report.pdfScaleUnchanged && report.mockPlaybackStatus === "complete" && report.tabSelectionClearsState && layoutPassed
      && report.navigationButtons && report.shortcuts && Number(report.toolbarContrast) >= 4.5 && report.settingsPaneReady && report.autoVoiceDiscovery && report.credentialsMasked && report.localWarmWithoutServices && report.themeMatchesRequested
      && report.noFloatingButtons && report.customShortcutFields && report.speechProtocols && report.profileCopyWithoutKey && report.customShortcutSaved;
    report.passed = report.passed && report.startShortcut && report.translationOffDoesNotStop && report.translationOffStopsAnalysis
      && report.ctrlClickSourceMapped && report.escapeStopsAndClears && glossFrames > 0 && glossAboveWordFrames > 0 && glossBoundsValid && report.nativeRealtimeLoopback
      && report.parentLanguageResolved && report.libraryLanguagesDiscovered && report.languageVoicesSaved && report.zoomRelocatesGloss;
    report.passed = report.passed && report.ctrlClickCanvasWithoutSelection && report.escapeFromToolbarPicker && report.escapeMainWindowKeyup
      && report.singlePointerClickStarted && report.singlePointerClickPaused && report.singlePointerTranslationToggle && report.singlePointerNavigation && report.distinctLanguageIcon && report.plainDoubleClickDoesNotJump
      && report.svgControlsAccessible && report.translationOnlyCard && report.settingsTabs && report.noRandomCandidateLists
      && report.nativeTranslationBeforeGloss && report.nativeTranslationGlossIdentity && Number(report.nativeTranslationContextChars) <= 2000
      && report.dynamicSplitCtrlClick && report.dynamicSplitEscape && report.splitCloseRestoresPrimary
      && report.keyboardUndo && report.keyboardRedo && report.dictionarySettings
      && report.smoothPlaybackDefault && report.strictWaitSaved && report.smoothPlaybackRestored && report.preferredPhrasesSaved
      && report.initialWaitHeld && report.boundedTranslationWait && report.lateTranslationShown && report.nextTranslationCorrect
      && report.autosaveInitiallyClean && report.noSaveExplanation && report.profileNamesOutsideAdvanced && report.pendingOnEdit && report.cleanAfterRevert
      && report.catalogRefreshKeepsClean && report.speechNativeModelSelection && report.translationNativeModelSelection && report.modelsUndoRestoresClean
      && report.descriptionIgnoresDraft && report.descriptionFollowsAutosave && report.descriptionFollowsHost && report.descriptionRemovedOnStop
      && report.settingsLayout && report.settingsHeaderAligned && report.settingsLanguagePreview && report.pluginIconLoaded && report.cleanAfterAutosave
      && report.nativeTranslationTargetLanguage && report.translationLanguageFieldsVisible && report.translationLanguageEditMarksDirty && report.translationLanguageUndoRestoresClean
      && report.translationLanguagesSaved && report.excludedLanguageKeepsSpeech && report.excludedLanguageSkipsAllAnalysis && report.excludedLanguageHidesTranslations
      && report.excludedLanguageKeepsGlobalSetting && report.languageOverrideRestoresTranslation && report.pluginAuthorVisible && report.pluginRepositoryVisible
      && report.nativeSpeechModelMenuOpened !== false && report.nativeTranslationModelMenuOpened !== false;
    report.passed = report.passed && report.defaultWordModePlayback && report.glossModeDefaultsToWord && report.phraseModeMarksDirty
      && report.phraseModeSaved && report.phraseModeReachesPlayback && report.semanticPhraseGlossShown
      && report.blankLanguageDefaultsKeepClean && report.blankLanguageDefaultsSaved && report.modelSelectionsSaved
      && report.speechDoubleClickEdits && report.speechEditingCancelRestoresClean && report.translationF2Edits && report.translationEditingCancelRestoresClean
      && report.pluginBrandingVisible;
    report.passed = report.passed && report.selectionSentenceStructure && report.selectionPopupWithinViewport && report.selectionBeforePlaybackWithoutSpeech
      && report.selectionRepeatReusesCache && report.selectionWordReusesGloss && report.selectionWordNavigation && report.selectionParagraphLogic && report.selectionParagraphWarmsSentences
      && report.selectionCloseButton && report.selectionGutterRelease && report.selectionRetryCapturedText && report.selectionRetryKeepsTranslation
      && report.selectionEscapeDiscardsLateAnalysis && report.selectionWarmsPlayback && report.selectionSplitView && report.selectionSplitCleanup;
    report.passed = report.passed && report.selectionToggleSVG && report.selectionTogglePreservesNativeSelection && report.selectionTogglePersistsSettings
      && report.selectionWorksWithReadingTranslationOff && report.selectionOffKeepsReadingTranslation && report.selectionExcludedLanguageControl
      && report.selectionTogglePersistsNewController && report.selectionToggleUpdatesAllControllers
      && report.selectionParagraphWholeRequest && report.selectionParagraphParallelAnalysis && report.selectionParagraphNoEarlyWarming
      && report.selectionParagraphNoPartialTranslation && report.selectionParagraphFlowingLayout && report.selectionParagraphDirectCache
      && report.selectionAnalysisMalformedJSONRecovery;
    report.passed = report.passed && report.selectionAnalysisAboveTranslation && report.selectionTranslationDivider && report.selectionPhraseRows
      && report.selectionUnboxedPhrases && report.selectionRoleTints && report.selectionNoExtraAnalysisRows && report.selectionSentenceBounded
      && report.selectionWordCompact && report.selectionPrimaryAvoidsNativeToolbar && report.selectionParagraphAnalysisAboveTranslation
      && report.selectionParagraphBounded && report.selectionParagraphNoExtraRows && report.selectionSplitWordCompact && report.selectionSplitAvoidsNativeToolbar
      && report.selectionNativeToolbarReflow && report.selectionOpaqueSurface;
    report.passed = report.passed && report.selectionParagraphSentenceUnits && report.selectionParagraphLeftAligned && report.selectionParagraphContinuousUnits
      && report.selectionSpeechDefaultOn && report.selectionSpeechOnlySelectedText && report.selectionSpeechWithoutEngine && report.selectionSpeechRealAudioClock
      && report.selectionSpeechDismissAborts && report.selectionSpeechNoLatePlayback && report.selectionSpeechIndependentOfTranslation
      && report.selectionPhraseUsesProvider && report.selectionSpeechFailureKeepsTranslation && report.selectionReplayUsesProvider
      && report.selectionWordSpeechErrorLayout && report.selectionHalfSentenceSkipped && report.selectionSpeechBlockedWhilePaused;
    report.passed = report.passed && report.selectionSpeechParagraphExactText && report.selectionSpeechReselectionAborts && report.selectionSpeechBlockedWhilePlaying;
    report.passed = report.passed && report.selectionPanelCopySVG && report.selectionPanelCopiesCompleteContent && report.selectionDiagnosticNotClipped
      && report.selectionErrorCopyIncludesDiagnostic && report.selectionPanelTextDrag && report.selectionPanelKeyboardCopy && report.selectionPanelSelectAll
      && report.selectionPanelSelectableStyles && report.selectionPanelAllButtonsSVG && report.selectionSpeechWordHighlight
      && report.selectionSpeechHighlightDismissed && report.selectionSpeechHighlightFollowsClock;
    report.passed = report.passed && report.selectionReportedSentenceReplies && report.selectionParagraphInlineAnnotations
      && report.selectionParagraphRoleColors && report.selectionParagraphPrefixTintsMatch && report.selectionParagraphAnnotationCopy;
    report.passed = report.passed && report.toolbarWrapsWhenFull && report.toolbarNotchCompact && report.toolbarRestoresWhenRoomReturns && report.toolbarStartupBeforeNativeButtons && report.toolbarShutdownCleansSection
      && report.toolbarControlsNoWindowDrag && report.toolbarNativeRowDrags && report.toolbarPointerFocusNoRing && report.selectionSpeechExclusionField;
    report.stage = "native-mock-tests-complete";
    await stopPlugin();
  } catch (e) {
    report.error = String(e);
    report.stack = String((e as { stack?: unknown })?.stack || "");
    report.consoleErrors = nativeErrors();
  }
  await IOUtils.writeUTF8(PathUtils.join(root, "report.json"), JSON.stringify(report, null, 2));
}
export async function shutdown(): Promise<void> { await stopPlugin(); }
