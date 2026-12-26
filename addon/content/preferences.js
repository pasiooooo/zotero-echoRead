/* SPDX-License-Identifier: AGPL-3.0-only */
(() => {
  // Zotero evaluates pane scripts before inserting the markup. Its synthetic
  // load event is dispatched on each top-level child and does not bubble.
  function onPaneLoad(event) {
    if (event.target?.id !== "l4r-preferences") return;
    document.removeEventListener("load", onPaneLoad, true);
    const ready = Zotero.Listening4Reading?.loadPreferences(window).catch(error => {
      Zotero.logError(error);
      const host = document.getElementById("l4r-settings-content");
      if (host) host.textContent = `设置加载失败：${error.message || error}`;
    });
    if (ready) event.waitUntil?.(ready);
  }
  document.addEventListener("load", onPaneLoad, true);
})();
