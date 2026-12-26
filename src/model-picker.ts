// SPDX-License-Identifier: AGPL-3.0-only
import { html } from "./ui";
import { preferenceLabels, type Caption } from "./preferences-language";

export function createModelPicker(win: Window, value: string, inputId: string, catalogId: string, onSelect: () => void, labels = preferenceLabels()) {
  const doc = win.document, element = html(doc, "div"), input = html(doc, "input"), catalog = html(doc, "div");
  element.className = "l4r-model-input";
  input.id = inputId; input.type = "text"; input.value = value; input.autocomplete = "off"; input.readOnly = true;
  // Zotero styles read-only text as unavailable. This combobox still accepts clicks and F2.
  input.setAttribute("no-native", "true");
  const aria: Caption = inputId.includes("speech") ? ["语音模型", "Speech model"] : ["翻译模型", "Translation model"];
  labels.bind(input, { aria, placeholder: ["单击选择模型，双击编辑", "Click to choose, double-click to edit"],
    title: ["单击选择模型，双击或按 F2 手动编辑", "Click to choose a model. Double-click or press F2 to type."] });
  input.setAttribute("role", "combobox"); input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-expanded", "false"); input.setAttribute("aria-controls", catalogId); input.setAttribute("aria-autocomplete", "none");
  catalog.id = catalogId; catalog.className = "l4r-model-list"; catalog.hidden = true;
  catalog.setAttribute("role", "listbox"); labels.bind(catalog, { aria });
  element.append(input, catalog);
  let models: string[] = [], options: HTMLButtonElement[] = [], active = -1, loading = false, error: Caption = "", editing = false, editStart = "", disposed = false;
  const closePopup = () => {
    catalog.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant");
  };
  const markActive = (index: number) => {
    const previous = options[active];
    if (previous && active !== index) previous.dataset.active = "false";
    active = index;
    const option = options[active];
    if (option) option.dataset.active = "true";
    if (option && !catalog.hidden) {
      input.setAttribute("aria-activedescendant", option.id);
      option.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  const choose = (model: string) => {
    if (disposed || !models.includes(model)) return;
    const changed = input.value !== model || editing;
    input.value = model; editing = false; input.readOnly = true; element.dataset.editing = "false";
    active = models.indexOf(model); closePopup();
    // Commit before focus or scrolling can interrupt the option's activation.
    if (changed) onSelect();
    options.forEach(option => {
      const selected = String(option.value === model);
      option.dataset.active = selected; option.setAttribute("aria-selected", selected);
    });
    input.focus();
  };
  const fitPopup = () => {
    if (catalog.hidden) return;
    const rect = element.getBoundingClientRect(), below = win.innerHeight - rect.bottom - 8, above = rect.top - 8;
    const side = below < 160 && above > below ? "above" : "below";
    catalog.dataset.side = side; catalog.style.maxHeight = `${Math.max(48, Math.min(240, (side === "above" ? above : below) - 4))}px`;
  };
  const draw = () => {
    const previous = options[active]?.value; catalog.replaceChildren(); options = [];
    models.forEach((model, i) => {
      const option = html(doc, "button"); option.type = "button"; option.id = `${catalogId}-option-${i}`;
      option.className = "l4r-model-option"; option.value = model; option.dataset.value = model; option.textContent = model;
      option.dataset.active = "false"; option.setAttribute("aria-selected", String(model === input.value));
      option.title = model; option.tabIndex = -1; option.setAttribute("role", "option");
      // Commit while the option is still visible, before a native focus change
      // can hide it and prevent the later click. Mouse fallback covers hosts
      // that do not emit pointer events; touch keeps its normal scroll gesture.
      option.addEventListener("pointerdown", event => {
        if (event.button !== 0 || event.pointerType === "touch") return;
        event.preventDefault(); event.stopPropagation(); choose(model);
      });
      option.addEventListener("mousedown", event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation(); choose(model);
      });
      option.addEventListener("pointermove", () => { if (active !== i) markActive(i); });
      option.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); choose(model); });
      catalog.append(option); options.push(option);
    });
    if (!models.length || loading || error) {
      const note = html(doc, "div"); note.className = "l4r-model-list-note"; note.setAttribute("role", "status");
      labels.bind(note, { text: loading ? ["正在获取模型…", "Loading models…"] :
        error || ["暂无可用模型，双击模型框手动输入", "No models available. Double-click to enter a model."] });
      catalog.append(note);
    }
    const selected = models.indexOf(input.value), remembered = previous ? models.indexOf(previous) : -1;
    fitPopup(); markActive(remembered >= 0 ? remembered : selected >= 0 ? selected : models.length ? 0 : -1);
  };
  const open = () => {
    if (disposed || editing) return;
    catalog.hidden = false; input.setAttribute("aria-expanded", "true");
    fitPopup(); const selected = models.indexOf(input.value); markActive(selected >= 0 ? selected : models.length ? 0 : -1);
  };
  const finishEditing = (cancel: boolean) => {
    if (!editing) return;
    if (cancel) input.value = editStart;
    editing = false; input.readOnly = true; element.dataset.editing = "false"; closePopup(); onSelect();
  };
  const beginEditing = () => {
    if (disposed || editing) return;
    closePopup(); editStart = input.value; editing = true; input.readOnly = false; element.dataset.editing = "true";
    input.focus(); input.select();
  };
  const close = () => { finishEditing(false); closePopup(); };
  const clicked = (event: MouseEvent) => { if (event.detail < 2) open(); };
  const doubleClicked = (event: MouseEvent) => { event.preventDefault(); beginEditing(); };
  const blurred = (event: FocusEvent) => {
    if (editing) { finishEditing(false); return; }
    // A null/internal focus destination must not discard a pending selection.
    if (event.relatedTarget && !element.contains(event.relatedTarget as Node)) closePopup();
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (event.key === "Tab") { close(); return; }
    if (event.key === "F2") { event.preventDefault(); event.stopPropagation(); beginEditing(); return; }
    if (editing) {
      if (event.key === "Escape" || event.key === "Enter") { event.preventDefault(); event.stopPropagation(); finishEditing(event.key === "Escape"); }
      return;
    }
    if (event.key === "Escape") { if (!catalog.hidden) { event.preventDefault(); event.stopPropagation(); closePopup(); } return; }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); event.stopPropagation();
      if (catalog.hidden) open();
      else if (models.length) markActive((active + (event.key === "ArrowDown" ? 1 : -1) + models.length) % models.length);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault(); event.stopPropagation(); if (catalog.hidden) open(); else if (active >= 0) choose(models[active]);
    }
  };
  const outside = (event: Event) => { if (!event.target || !element.contains(event.target as Node)) close(); };
  const windowBlurred = (event: FocusEvent) => { if (event.target === win) close(); };
  input.addEventListener("click", clicked); input.addEventListener("dblclick", doubleClicked);
  input.addEventListener("keydown", keydown); input.addEventListener("blur", blurred);
  doc.addEventListener("pointerdown", outside, true); win.addEventListener("blur", windowBlurred);
  draw();
  return { element, input, catalog,
    setModels(values: string[]) {
      models = [...new Set(values.filter(model => typeof model === "string" && model.trim()).map(model => model.trim()))]; error = ""; draw();
    },
    setLoading(value: boolean) { loading = value; input.setAttribute("aria-busy", String(loading)); catalog.setAttribute("aria-busy", String(loading)); draw(); },
    setError(message: Caption) { error = message; draw(); },
    close,
    dispose() {
      if (disposed) return; disposed = true; editing = false; input.readOnly = true; closePopup();
      doc.removeEventListener("pointerdown", outside, true); win.removeEventListener("blur", windowBlurred);
      input.removeEventListener("click", clicked); input.removeEventListener("dblclick", doubleClicked);
      input.removeEventListener("keydown", keydown); input.removeEventListener("blur", blurred);
    }
  };
}
