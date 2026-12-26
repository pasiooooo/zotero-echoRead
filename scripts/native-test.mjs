import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import AdmZip from "adm-zip";
import { buildAddon } from "./build.mjs";
import { readProjectVersion } from "./release.mjs";
import { makeFixture, makeLayoutFixture } from "./fixture.mjs";
import { mockRealtimeServer } from "../test/native/realtime-server.mjs";

const interactive = process.argv.includes("--interactive");
const smoke = process.argv.includes("--smoke");
const headless = (!interactive || smoke) && !process.argv.includes("--visible");
const root = await mkdtemp(join(tmpdir(), "listening4reading-test-"));
const profile = join(root, "profile");
const data = join(root, "data");
await mkdir(profile);
await mkdir(data);
await writeFile(join(root, "SANDBOX_ONLY"), "Zotero EchoRead isolated test. No production data.\n");
const realtime = interactive ? undefined : await mockRealtimeServer();
process.once("exit", () => realtime?.close());
await makeFixture(join(root, "fixture.pdf"));
await makeLayoutFixture(join(root, "layout-fixture.pdf"));
const testAddon = await buildAddon(join(root, "test-addon"), true);
await mkdir(join(profile, "extensions"));
const xpi = new AdmZip();
xpi.addLocalFolder(testAddon);
xpi.writeZip(join(profile, "extensions", "listening4reading@local.xpi"));
const prefs = {
  ...(process.argv.includes("--debug-install") ? { "extensions.logging.enabled": true, "devtools.console.stdout.chrome": true, "browser.dom.window.dump.enabled": true } : {}),
  "extensions.zotero.useDataDir": true,
  "extensions.zotero.dataDir": data,
  "extensions.zotero.firstRun2": false,
  // Never run host word-processor installers from a disposable test profile.
  "extensions.zoteroWinWordIntegration.skipInstallation": true,
  "extensions.zoteroMacWordIntegration.skipInstallation": true,
  "extensions.zoteroOpenOfficeIntegration.skipInstallation": true,
  "browser.theme.toolbar-theme": process.argv.includes("--light") ? 1 : 0,
  "layout.css.prefers-color-scheme.content-override": process.argv.includes("--light") ? 1 : 0,
  "extensions.listening4reading.sandboxTheme": process.argv.includes("--light") ? "light" : "dark",
  "extensions.listening4reading.sandboxExpectedVersion": await readProjectVersion(),
  "extensions.zotero.httpServer.enabled": false,
  "extensions.zotero.automaticScraperUpdates": false,
  "extensions.zotero.sync.autoSync": false,
  "extensions.autoDisableScopes": 0,
  "extensions.enabledScopes": 15,
  "extensions.update.enabled": false,
  "extensions.listening4reading.sandboxRoot": root,
  "extensions.listening4reading.sandboxMode": interactive ? "interactive" : "mock",
  "extensions.listening4reading.sandboxSmoke": smoke,
  "extensions.listening4reading.sandboxRealtimeURL": realtime?.url || "",
  "app.update.auto": false,
  "browser.shell.checkDefaultBrowser": false,
  "toolkit.telemetry.enabled": false,
  "media.autoplay.default": 0,
  "media.block-autoplay-until-in-foreground": false
};
await writeFile(join(profile, "user.js"), Object.entries(prefs)
  .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n"));
console.log(`Isolated profile: ${profile}\nIsolated data: ${data}`);
const child = spawn(process.env.ZOTERO_BIN || (process.platform === "win32"
  ? join(process.env.ProgramFiles, "Zotero", "zotero.exe") : "/Applications/Zotero.app/Contents/MacOS/zotero"), [
  "-no-remote", "-new-instance", "-profile", profile, "-datadir", data, "-purgecaches",
  ...(headless ? ["-headless"] : [])
], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
  ...(headless ? { MOZ_HEADLESS: "1", MOZ_HEADLESS_WIDTH: "1440", MOZ_HEADLESS_HEIGHT: "1000" } : {}) } });
const stopChild = () => { if (child.exitCode === null) child.kill("SIGTERM"); };
process.once("SIGINT", stopChild);
process.once("SIGTERM", stopChild);
child.stdout.on("data", b => process.stdout.write(b));
child.stderr.on("data", b => process.stderr.write(b));
child.on("error", e => { console.error(e.message); process.exitCode = 1; });
const deadline = Date.now() + 90_000;
let report;
while (Date.now() < deadline && child.exitCode === null) {
  try { report = JSON.parse(await readFile(join(root, "report.json"), "utf8")); break; }
  catch { await new Promise(r => setTimeout(r, 1000)); }
}
if (report) console.log(JSON.stringify(report, null, 2));
else {
  console.error(`No native report. Inspect ${root}`);
  try { console.error(await readFile(join(root, "bootstrap-error.json"), "utf8")); } catch {}
  try { console.error(await readFile(join(root, "progress.json"), "utf8")); } catch {}
  process.exitCode = 1;
}
if (!interactive || smoke || !report?.passed) stopChild();
realtime?.close();
if (!report?.passed) process.exitCode = 1;
await mkdir("build", { recursive: true });
await writeFile(interactive ? "build/sandbox-session.json" : "build/native-report.json", JSON.stringify({ sandboxRoot: root, headless, ...report }, null, 2));
if (interactive && !smoke && report?.passed) {
  console.log("Interactive sandbox ready. Configure APIs in Zotero Settings > Zotero EchoRead. Do not connect your production sync account. Ctrl-C stops only this isolated instance.");
  await new Promise(resolve => child.once("exit", resolve));
}
