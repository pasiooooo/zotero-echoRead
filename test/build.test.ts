import { fc, cases } from "./properties";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const AdmZip = require("adm-zip");

describe("installable independent add-on", () => {
  it("packages valid Zotero 10/11 metadata and excludes the sandbox harness", async () => {
    execFileSync(process.execPath, ["scripts/build.mjs"]);
    const version = JSON.parse(readFileSync("package.json", "utf8")).version;
    const zip = new AdmZip(`build/Zotero-EchoRead-${version}.xpi`);
    expect(zip.getEntries().some((entry: { entryName: string }) => /(?:^|\/)\.DS_Store$/.test(entry.entryName))).toBe(false);
    const manifest = JSON.parse(zip.readAsText("manifest.json"));
    expect(manifest.version).toBe(version);
    expect(manifest).toMatchObject({ name: "Zotero EchoRead", author: "pasiooooo", homepage_url: "https://github.com/pasiooooo/zotero-echoRead" });
    expect(JSON.parse(readFileSync("package.json", "utf8")).name).toBe("zotero-echoread");
    expect(manifest.applications.zotero).toMatchObject({ id: "listening4reading@local", strict_min_version: "10.0.7", strict_max_version: "11.*" });
    expect(manifest.applications.zotero.update_url).toBe("https://raw.githubusercontent.com/pasiooooo/zotero-echoRead/main/updates.json");
    expect(zip.getEntries().map((e: { entryName: string }) => e.entryName).sort()).toEqual([
      "LICENSE", "THIRD_PARTY.md", "_locales/en/messages.json", "_locales/zh/messages.json", "bootstrap.js", "content/icon.svg", "content/main.js",
      "content/preferences.css", "content/preferences.js", "content/preferences.xhtml", "manifest.json"
    ]);
    expect(manifest).toMatchObject({ description: "__MSG_description__", default_locale: "en" });
    for (const [locale, sample] of [["en", "synced translations"], ["zh", "同步显示译文"]]) {
      const { description } = JSON.parse(zip.readAsText(`_locales/${locale}/messages.json`));
      expect(description.message).toContain(sample);
      expect(description.message.length).toBeLessThanOrEqual(132);
    }
    expect(Object.values(manifest.icons)).toEqual(Array(4).fill("content/icon.svg"));
    const icon = zip.readAsText("content/icon.svg");
    expect(icon).toContain('viewBox="0 0 48 48"');
    expect(icon).not.toMatch(/<script|<image|<foreignObject|href=/iu);
    expect(zip.readAsText("content/preferences.css")).toContain(".l4r-settings");
    const notices = zip.readAsText("THIRD_PARTY.md");
    expect(notices).toContain("readest/js-mdict");
    expect(notices).toContain("minilzo-js");
    expect(notices).toContain("fflate");
    const feed = JSON.parse(readFileSync("updates.json", "utf8"));
    const xpi = `Zotero-EchoRead-${version}.xpi`;
    expect(feed).toEqual({ addons: { "listening4reading@local": { updates: [{
      version,
      update_link: `https://github.com/pasiooooo/zotero-echoRead/releases/download/v${version}/${xpi}`,
      update_hash: "sha256:" + createHash("sha256").update(readFileSync("build/" + xpi)).digest("hex"),
      applications: { zotero: { strict_min_version: "10.0.7", strict_max_version: "11.*" } }
    }] } } });
    const bootstrap = zip.readAsText("bootstrap.js");
    expect(bootstrap).toContain("function shutdown");
    expect(bootstrap).toContain("loadSubScriptWithOptions");
    expect(bootstrap).toContain("ignoreCache: true");
    expect(bootstrap).toContain("allowUnsafeURL: true");
    const markup = zip.readAsText("content/preferences.xhtml");
    expect(markup).not.toContain("onload=");
    // Zotero evaluates scripts before inserting the pane, then dispatches a
    // non-bubbling load on each child (including unrelated headings).
    const window = {}, loadPreferences = vi.fn(async (_win: unknown) => {}), waitUntil = vi.fn();
    const document = { addEventListener: vi.fn(), removeEventListener: vi.fn(), getElementById: () => null };
    runInNewContext(zip.readAsText("content/preferences.js"), { document, window, Zotero: { Listening4Reading: { loadPreferences } } });
    expect(document.addEventListener).toHaveBeenCalledWith("load", expect.any(Function), true);
    const handle = document.addEventListener.mock.calls[0][1];
    handle({ target: { id: "another-pane" }, waitUntil });
    expect(loadPreferences).not.toHaveBeenCalled(); expect(document.removeEventListener).not.toHaveBeenCalled();
    handle({ target: { id: markup.match(/<vbox id="([^"]+)"/)?.[1] }, waitUntil });
    expect(document.removeEventListener).toHaveBeenCalledWith("load", handle, true);
    expect(loadPreferences).toHaveBeenCalledWith(window);
    expect(waitUntil).toHaveBeenCalledOnce(); await waitUntil.mock.calls[0][0];
    expect(zip.readAsText("LICENSE")).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(zip.readAsText("THIRD_PARTY.md")).toContain("Zotero");
    const code = zip.readAsText("content/main.js");
    expect(code).toContain("content/preferences.js");
    expect(code).toContain("stream/with-timestamp");
    expect(code).not.toContain("sandbox-dummy");
    expect(code).not.toContain("importFromFile");
    expect(code).not.toContain("silentFixture");
    expect(code).not.toContain("test-official-voice");
    const source = new AdmZip(`build/Zotero-EchoRead-${version}-source.zip`);
    expect(source.getEntry("src/engine.ts")).toBeTruthy();
    expect(source.getEntry("package-lock.json")).toBeTruthy();
    expect(source.getEntry("CHANGELOG.md")).toBeTruthy();
    expect(source.getEntry("scripts/release.mjs")).toBeTruthy();
    expect(source.getEntry(".github/workflows/release.yml")).toBeTruthy();
    expect(source.getEntry("services/index-bridge/server.py")).toBeTruthy();
    expect(source.getEntry("services/index-bridge/voices.example.json")).toBeTruthy();
    expect(source.getEntries().some((entry: { entryName: string }) => /\.(wav|mp3|pyc)$|checkpoints|__pycache__|services\/index-bridge\/voices\.json/.test(entry.entryName))).toBe(false);
    expect(source.getEntries().some((entry: { entryName: string }) => /node_modules|\/profile\/|logins\.json|(?:^|\/)\.DS_Store$/.test(entry.entryName))).toBe(false);
    const files = readFileSync("scripts/source-files.txt", "utf8").trim().split(/\r?\n/u);
    expect(source.getEntries().map((e: { entryName: string }) => e.entryName).sort()).toEqual(files);
    expect(files).toContain("updates.json");
    expect(files).toContain("test/fixtures/selection-replies.ts");
    expect(files.filter(f => /^(tasks\/|build\/)|\.(log|pdf|sqlite|xpi|zip|pem|key)$/iu.test(f))).toEqual([]);
    expect(files.filter(f => /^docs\//iu.test(f))).toEqual([
      "docs/README.zh-CN.md",
      "docs/demo/listening-dark.png",
      "docs/demo/listening-light.png",
      "docs/demo/selection-paragraph.png",
      "docs/demo/selection-sentence.png",
      "docs/release-notes.md",
      "docs/usage.md",
      "docs/usage.zh-CN.md",
    ]);
    for (const file of files) {
      expect(source.readFile(file).equals(readFileSync(file)), file).toBe(true);
    }
    const checksums = readFileSync("build/SHA256SUMS.txt", "utf8").trim().split("\n");
    expect(checksums).toHaveLength(2);
    for (const line of checksums) {
      const [hash, file] = line.split("  ");
      expect(hash).toBe(createHash("sha256").update(readFileSync(`build/${file}`)).digest("hex"));
    }
    expect(readFileSync("scripts/native-test.mjs", "utf8")).toContain('"-datadir", data');
  });
});

it("1.4.5/3 — the shared XPI and source filter rejects directory metadata at any depth", async () => {
  const { packageFile } = await import("../scripts/build.mjs" as string);
  const folder = fc.stringMatching(/^[a-zA-Z0-9_-]{1,10}$/);
  fc.assert(fc.property(fc.array(folder, { maxLength: 10 }), folder, fc.constantFrom("/", "\\"), (path, name, sep) => {
    const entry = (end: string) => [...path, end].join(sep);
    expect(packageFile(entry(".DS_Store"))).toBe(false);
    expect(packageFile(entry(name + ".DS_Store"))).toBe(true);
    expect(packageFile(entry(name + ".ts"))).toBe(true);
  }), cases());
});
