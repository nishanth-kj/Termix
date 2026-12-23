// A plain text editor tab for one remote file.

import { invoke, messageOf, type TextFile } from "./api";
import { withConsent } from "./consent";
import { ask, button, element, formatBytes, stateBox, toast } from "./dom";
import { baseName } from "./paths";
import { machineName } from "./state";
import { openTab, refreshTab, type Tab } from "./workbench";

function lineNumbers(gutter: HTMLElement, text: string): void {
  const lines = String(text.split("\n").length);
  if (gutter.dataset.lines === lines) return;
  gutter.dataset.lines = lines;
  gutter.textContent = Array.from({ length: Number(lines) }, (_, index) => index + 1).join("\n");
}

export function openEditor(machineId: string, path: string): void {
  openTab({
    key: `edit:${machineId}:${path}`,
    kind: "editor",
    title: baseName(path),
    icon: "file",
    machineId,
    create: (panel, tab) => buildEditor(panel, tab, machineId, path),
  });
}

function buildEditor(panel: HTMLElement, tab: Tab, machineId: string, path: string) {
  let saved = "";
  const status = element("span", "hint grow");
  status.setAttribute("role", "status");
  const save = button("Save", () => void write(), { icon: "save", className: "small primary", label: "Save (Ctrl+S)" });
  save.disabled = true;
  const toolbar = element("div", "toolbar");
  toolbar.append(element("span", "mono crumb-path", `${machineName(machineId)}:${path}`), status, save);

  const gutter = element("pre", "gutter");
  gutter.setAttribute("aria-hidden", "true");
  const text = element("textarea", "code");
  text.spellcheck = false;
  text.wrap = "off";
  text.setAttribute("aria-label", `Contents of ${path}`);
  text.setAttribute("autocapitalize", "off");
  text.dataset.autofocus = "";
  const area = element("div", "code-area");
  area.append(gutter, text);
  area.hidden = true;
  const loading = stateBox("loading", `Opening ${baseName(path)}…`);
  panel.append(toolbar, loading, area);

  const setDirty = () => {
    const dirty = text.value !== saved;
    save.disabled = !dirty;
    if (tab.dirty !== dirty) {
      tab.dirty = dirty;
      refreshTab(tab);
    }
  };

  async function load(): Promise<void> {
    try {
      const file = await withConsent(machineId, ({ id, credentials, trust }) => invoke<TextFile>("sftp_read_text", { id, path, credentials, trust }));
      if (file === undefined) {
        loading.replaceWith(stateBox("empty", "Cancelled. Close this tab and open the file again."));
        return;
      }
      saved = file.content;
      text.value = file.content;
      lineNumbers(gutter, file.content);
      status.textContent = formatBytes(file.size);
      loading.remove();
      area.hidden = false;
      text.focus();
    } catch (error) {
      loading.replaceWith(stateBox("error", messageOf(error)));
    }
  }

  async function write(): Promise<boolean> {
    if (area.hidden || text.value === saved) return true;
    const content = text.value;
    save.disabled = true;
    status.textContent = "Saving…";
    try {
      const done = await withConsent(machineId, ({ id, credentials, trust }) => invoke("sftp_write_text", { id, path, content, credentials, trust }).then(() => true));
      if (!done) {
        status.textContent = "Not saved.";
        setDirty();
        return false;
      }
      saved = content;
      status.textContent = `Saved at ${new Date().toLocaleTimeString()}`;
      setDirty();
      return true;
    } catch (error) {
      status.textContent = "";
      toast(messageOf(error), "error");
      setDirty();
      return false;
    }
  }

  text.addEventListener("input", () => {
    lineNumbers(gutter, text.value);
    setDirty();
  });
  text.addEventListener("scroll", () => {
    gutter.scrollTop = text.scrollTop;
  });
  text.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.code === "KeyS") {
      event.preventDefault();
      void write();
    } else if (event.key === "Escape") {
      // Lets keyboard users leave the field, since Tab types a tab here.
      text.blur();
    } else if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      text.setRangeText("\t", text.selectionStart, text.selectionEnd, "end");
      text.dispatchEvent(new Event("input"));
    }
  });

  void load();
  return {
    beforeClose: async () => {
      if (!tab.dirty) return true;
      const discard = await ask({
        title: `Close ${baseName(path)} without saving?`,
        body: "Your changes to this file will be lost.",
        confirm: "Discard changes",
        danger: true,
      });
      return Boolean(discard);
    },
    onShow: () => {
      if (!area.hidden) text.focus();
    },
  };
}

