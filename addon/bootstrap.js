/* SPDX-License-Identifier: AGPL-3.0-only */
var context;
var shuttingDown = false;

function startup(data) {
  shuttingDown = false;
  initialize(data).catch(async error => {
    Zotero.logError(error);
    const root = Services.prefs.getStringPref("extensions.listening4reading.sandboxRoot", "");
    try {
      const expected = Zotero.File.pathToFile(PathUtils.join(root, "profile")); expected.normalize();
      const actual = Zotero.File.pathToFile(Zotero.Profile.dir); actual.normalize();
      if (PathUtils.filename(root).startsWith("listening4reading-test-") && actual.equals(expected) && await IOUtils.exists(PathUtils.join(root, "SANDBOX_ONLY"))) {
        await IOUtils.writeUTF8(PathUtils.join(root, "bootstrap-error.json"), JSON.stringify({ error: String(error), stack: error.stack }));
      }
    } catch {}
  });
}

async function initialize(data) {
  await Zotero.initializationPromise;
  await Zotero.uiReadyPromise;
  if (shuttingDown) return;
  const win = Zotero.getMainWindow();
  context = {
    Zotero, Services, ChromeUtils, IOUtils, PathUtils,
    Cc: Components.classes, Ci: Components.interfaces, Cu: Components.utils,
    console: win.console, setTimeout, clearTimeout, setInterval, clearInterval,
    fetch, Blob, URL, TextDecoder, TextEncoder, atob, btoa, Response: win.Response,
    AbortController: win.AbortController,
    crypto: win.crypto, structuredClone: win.structuredClone.bind(win), WebSocket: win.WebSocket,
    DOMException: win.DOMException,
    rootURI: data.rootURI
  };
  if (Services.scriptloader.loadSubScriptWithOptions) {
    Services.scriptloader.loadSubScriptWithOptions(data.rootURI + "content/main.js", { target: context, ignoreCache: true, allowUnsafeURL: true });
  } else {
    Services.scriptloader.loadSubScript(data.rootURI + "content/main.js", context);
  }
  await context.Listening4Reading.startup();
}

async function shutdown() {
  shuttingDown = true;
  if (context) await context.Listening4Reading.shutdown();
  context = undefined;
}

function install() {}
function uninstall() {}
function onMainWindowLoad() {}
function onMainWindowUnload() {}
