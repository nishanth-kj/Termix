// The SFTP file browser, one tab per machine.

import { invoke, messageOf, type Listing, type RemoteEntry } from "./api";
import { withConsent, type Consent } from "./consent";
import {
  ask, base64ToBytes, button, downloadBlob, element, fileToBase64, formatBytes, icon, iconButton, isMobile,
  pickers, showMenu, stateBox, toast, type MenuItem,
} from "./dom";
import { openEditor } from "./editor";
import { joinRemote, parentOf } from "./paths";
import { machineName } from "./state";
import { activeTab, openTab } from "./workbench";

/** The backend refuses larger transfers through the webview. */
const MOBILE_LIMIT = 64 * 1024 * 1024;

const folders = new Map<string, string>();

/** The folder shown in the focused files tab. */
export function currentFolder(): string {
  const tab = activeTab();
  return (tab?.kind === "files" && tab.machineId && folders.get(tab.machineId)) || ".";
}

interface Browser {
  machineId: string;
  status: HTMLElement;
  crumbs: HTMLElement;
  list: HTMLElement;
  picker: HTMLInputElement;
}

const folderOf = (browser: Browser): string => folders.get(browser.machineId) ?? ".";

/** Runs a file action with consent and reports its failure in the status line. */
async function fileAction<T>(browser: Browser, run: (consent: Consent) => Promise<T>, done?: (result: T) => void | Promise<void>): Promise<void> {
  try {
    const result = await withConsent(browser.machineId, run);
    if (result === undefined) {
      browser.status.textContent = "Cancelled.";
      return;
    }
    if (done) await done(result);
  } catch (error) {
    browser.status.textContent = messageOf(error);
  }
}

const reload = (browser: Browser) => listFiles(browser, folderOf(browser));

async function listFiles(browser: Browser, path: string): Promise<void> {
  browser.status.textContent = "Loading…";
  if (!browser.list.querySelector(".file-row")) browser.list.replaceChildren(stateBox("loading", "Loading the folder…"));
  try {
    const listing = await withConsent(browser.machineId, ({ id, credentials, trust }) => invoke<Listing>("sftp_list", { id, credentials, trust, path }));
    if (listing === undefined) {
      browser.status.textContent = "Cancelled.";
      if (!browser.list.querySelector(".file-row")) browser.list.replaceChildren(stateBox("empty", "Sign in to see this machine's files."));
      return;
    }
    folders.set(browser.machineId, listing.path);
    renderCrumbs(browser, listing.path);
    browser.status.textContent = listing.entries.length === 0 ? "This folder is empty." : `${listing.entries.length} items`;
    const sorted = [...listing.entries].sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name));
    browser.list.replaceChildren(header(), ...sorted.map((entry) => fileRow(browser, entry)));
    if (sorted.length === 0) browser.list.append(stateBox("empty", "Nothing here yet."));
  } catch (error) {
    browser.status.textContent = messageOf(error);
    browser.list.replaceChildren(stateBox("error", messageOf(error)));
  }
}

function renderCrumbs(browser: Browser, path: string): void {
  const parts = path.split("/").filter(Boolean);
  const link = (label: string, target: string) => button(label, () => void listFiles(browser, target), { label: `Open ${target}` });
  const items: HTMLElement[] = [link("/", "/")];
  parts.forEach((part, index) => {
    if (index > 0) items.push(element("span", "", "/"));
    items.push(link(part, `/${parts.slice(0, index + 1).join("/")}`));
  });
  browser.crumbs.replaceChildren(...items);
}

function header(): HTMLElement {
  const row = element("div", "file-row file-head");
  row.append(element("span"), element("span", "file-name", "Name"), element("span", "file-meta size", "Size"), element("span", "file-meta date", "Modified"), element("span"));
  return row;
}

/* Actions on one entry */

async function download(browser: Browser, entry: RemoteEntry): Promise<void> {
  if (isMobile()) {
    if (entry.size > MOBILE_LIMIT) {
      browser.status.textContent = `${entry.name} is larger than ${formatBytes(MOBILE_LIMIT)}, the limit on this device.`;
      return;
    }
    browser.status.textContent = `Downloading ${entry.name}…`;
    await fileAction(browser, ({ id, credentials, trust }) => invoke<string>("sftp_read_base64", { id, credentials, trust, path: entry.path }), (data) => {
      downloadBlob(entry.name, base64ToBytes(data));
      browser.status.textContent = `Downloaded ${entry.name}`;
    });
    return;
  }
  const local = await pickers.saveFile(entry.name);
  if (!local) return;
  browser.status.textContent = `Downloading ${entry.name}…`;
  await fileAction(browser, ({ id, credentials, trust }) => invoke<number>("sftp_download", { id, credentials, trust, remote: entry.path, local }), (bytes) => {
    browser.status.textContent = `Downloaded ${formatBytes(bytes)} to ${local}`;
  });
}

async function rename(browser: Browser, entry: RemoteEntry): Promise<void> {
  const name = await ask({ title: `Rename ${entry.name}`, body: "Enter the new name.", input: "New name", value: entry.name, confirm: "Rename" });
  if (!name || name === entry.name) return;
  await fileAction(browser, ({ id, credentials, trust }) => invoke("sftp_rename", { id, credentials, trust, from: entry.path, to: joinRemote(parentOf(entry.path), name) }), () => reload(browser));
}

async function move(browser: Browser, entry: RemoteEntry): Promise<void> {
  const folder = await ask({ title: `Move ${entry.name}`, body: "Enter the folder to move it into.", input: "Destination folder", value: parentOf(entry.path), confirm: "Move" });
  if (!folder) return;
  const to = joinRemote(folder.trim(), entry.name);
  if (to === entry.path) return;
  await fileAction(browser, ({ id, credentials, trust }) => invoke("sftp_rename", { id, credentials, trust, from: entry.path, to }), () => {
    toast(`Moved ${entry.name} to ${folder}`);
    return reload(browser);
  });
}

async function remove(browser: Browser, entry: RemoteEntry): Promise<void> {
  const yes = await ask({
    title: `Delete ${entry.name}?`,
    body: entry.is_dir ? "Only an empty folder can be deleted. This cannot be undone." : "This cannot be undone.",
    code: entry.path,
    confirm: "Delete",
    danger: true,
  });
  if (!yes) return;
  await fileAction(browser, ({ id, credentials, trust }) => invoke("sftp_remove", { id, credentials, trust, path: entry.path, isDir: entry.is_dir }), () => reload(browser));
}

function entryActions(browser: Browser, entry: RemoteEntry): MenuItem[] {
  const items: MenuItem[] = [];
  if (entry.is_dir) items.push({ label: "Open", icon: "folder", run: () => void listFiles(browser, entry.path) });
  else {
    items.push({ label: "Edit", icon: "edit", run: () => openEditor(browser.machineId, entry.path) });
    items.push({ label: "Download", icon: "download", run: () => void download(browser, entry) });
  }
  items.push(
    { label: "Rename", icon: "pencil", run: () => void rename(browser, entry) },
    { label: "Move", icon: "move", run: () => void move(browser, entry) },
    { label: "Delete", icon: "trash", run: () => void remove(browser, entry), danger: true },
  );
  return items;
}

function fileRow(browser: Browser, entry: RemoteEntry): HTMLElement {
  const row = element("div", `file-row${entry.is_dir ? " dir" : ""}`);
  row.dataset.name = entry.name;
  row.append(icon(entry.is_dir ? "folder" : entry.is_symlink ? "link" : "file"));
  const open = entry.is_dir ? () => void listFiles(browser, entry.path) : () => openEditor(browser.machineId, entry.path);
  const name = button(entry.name, open, { className: "file-name", label: entry.is_dir ? `Open folder ${entry.name}` : `Edit ${entry.name}` });
  row.append(name);
  row.append(element("span", "file-meta size", entry.is_dir ? "" : formatBytes(entry.size)));
  row.append(element("span", "file-meta date", entry.modified_unix ? new Date(entry.modified_unix * 1000).toLocaleString() : ""));
  const actions = element("div", "file-actions");
  for (const item of entryActions(browser, entry).filter((action) => action.label !== "Open")) {
    actions.append(iconButton(item.icon ?? "blank", `${item.label} ${entry.name}`, item.run, item.danger ? "bad-hover" : ""));
  }
  row.append(actions);
  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    showMenu(event.clientX, event.clientY, entryActions(browser, entry));
  });
  return row;
}

/* Folder actions */

async function goTo(browser: Browser): Promise<void> {
  const path = await ask({ title: "Go to a folder", body: "Enter a path on the machine.", input: "Folder", value: folderOf(browser), confirm: "Open" });
  if (path) await listFiles(browser, path);
}

async function makeFolder(browser: Browser): Promise<void> {
  const name = await ask({ title: "New folder", body: `Create it inside ${folderOf(browser)}.`, input: "Folder name", confirm: "Create" });
  if (!name) return;
  await fileAction(browser, ({ id, credentials, trust }) => invoke("sftp_mkdir", { id, credentials, trust, path: joinRemote(folderOf(browser), name) }), () => reload(browser));
}

async function makeFile(browser: Browser): Promise<void> {
  const name = await ask({ title: "New file", body: `Create an empty file inside ${folderOf(browser)}.`, input: "File name", confirm: "Create" });
  if (!name) return;
  const path = joinRemote(folderOf(browser), name);
  await fileAction(browser, ({ id, credentials, trust }) => invoke("sftp_write_text", { id, credentials, trust, path, content: "" }), async () => {
    await reload(browser);
    openEditor(browser.machineId, path);
  });
}

async function upload(browser: Browser): Promise<void> {
  if (isMobile()) {
    browser.picker.click();
    return;
  }
  const local = await pickers.openFile();
  if (!local) return;
  const name = local.split(/[\\/]/).pop() ?? local;
  browser.status.textContent = `Uploading ${name}…`;
  await fileAction(browser, ({ id, credentials, trust }) => invoke("sftp_upload", { id, credentials, trust, local, remote: joinRemote(folderOf(browser), name) }), () => reload(browser));
}

/** Mobile uploads go through the webview's file input as base64. */
async function uploadPicked(browser: Browser): Promise<void> {
  const file = browser.picker.files?.[0];
  browser.picker.value = "";
  if (!file) return;
  if (file.size > MOBILE_LIMIT) {
    browser.status.textContent = `${file.name} is larger than ${formatBytes(MOBILE_LIMIT)}, the limit on this device.`;
    return;
  }
  browser.status.textContent = `Uploading ${file.name}…`;
  try {
    const data = await fileToBase64(file);
    const path = joinRemote(folderOf(browser), file.name);
    await fileAction(browser, ({ id, credentials, trust }) => invoke<number>("sftp_write_base64", { id, credentials, trust, path, data }), () => reload(browser));
  } catch (error) {
    browser.status.textContent = messageOf(error);
  }
}

export function openFiles(machineId: string): void {
  openTab({
    key: `files:${machineId}`,
    kind: "files",
    title: `${machineName(machineId)} — files`,
    icon: "folder",
    machineId,
    create: (panel) => {
      const browser: Browser = {
        machineId,
        status: element("p", "hint files-status"),
        crumbs: element("nav", "crumbs"),
        list: element("div", "file-table"),
        picker: element("input"),
      };
      browser.status.setAttribute("role", "status");
      browser.crumbs.setAttribute("aria-label", "Current folder");
      browser.list.setAttribute("aria-label", "Files");
      browser.picker.type = "file";
      browser.picker.hidden = true;
      browser.picker.addEventListener("change", () => void uploadPicked(browser));

      const toolbar = element("div", "toolbar");
      toolbar.append(
        iconButton("up", "Parent folder", () => void listFiles(browser, parentOf(folderOf(browser))), "files-up"),
        browser.crumbs,
        button("Go to…", () => void goTo(browser), { className: "small files-go" }),
        iconButton("refresh", "Refresh", () => void reload(browser), "files-refresh"),
        button("Folder", () => void makeFolder(browser), { icon: "new-folder", className: "small files-mkdir", label: "New folder" }),
        button("File", () => void makeFile(browser), { icon: "new-file", className: "small files-new", label: "New file" }),
        button("Upload", () => void upload(browser), { icon: "upload", className: "small files-upload" }),
      );
      const page = element("div", "page");
      page.append(toolbar, browser.status, browser.list, browser.picker);
      panel.append(page);
      void listFiles(browser, folderOf(browser));
      return {};
    },
  });
}

