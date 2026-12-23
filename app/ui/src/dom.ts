// Small DOM, formatting and dialog helpers shared by every view.

import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";

export const $ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T => {
  const node = root.querySelector<T>(selector);
  if (!node) throw new Error(`missing ${selector}`);
  return node;
};

export const field = (form: HTMLFormElement, name: string) => form.elements.namedItem(name) as HTMLInputElement;

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

interface ButtonOptions {
  icon?: string;
  className?: string;
  /** Shown as the tooltip and read by screen readers. Defaults to the text. */
  label?: string;
}

export function button(text: string, onClick: (event: MouseEvent) => void, options: ButtonOptions = {}): HTMLButtonElement {
  const node = element("button", options.className ?? "");
  node.type = "button";
  if (options.icon) node.append(icon(options.icon));
  if (text) node.append(text);
  const label = options.label ?? text;
  if (label) node.setAttribute("aria-label", label);
  if (options.label) node.title = options.label;
  node.addEventListener("click", onClick);
  return node;
}

/** A square button with only an icon. */
export function iconButton(name: string, label: string, onClick: (event: MouseEvent) => void, className = ""): HTMLButtonElement {
  return button("", onClick, { icon: name, label, className: `icon-button ${className}`.trim() });
}

export function isMobile(): boolean {
  return document.body.classList.contains("mobile");
}

/* Formatting. Missing numbers are shown as a dash, never invented. */

export const DASH = "—";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = -1;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export const formatRate = (bytesPerSecond: number): string => `${formatBytes(Math.round(bytesPerSecond))}/s`;

export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days > 0 ? `${days} d ${hours} h` : `${hours} h ${minutes} m`;
}

export const formatPercent = (fraction: number | null): string => (fraction === null ? DASH : `${(fraction * 100).toFixed(0)}%`);

export const formatDate = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : "Never");

/* Toasts */

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, kind: "ok" | "error" = "ok"): void {
  const box = $("#toast");
  box.textContent = text;
  box.dataset.kind = kind;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 4000);
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied");
  } catch {
    toast("The clipboard is not available here", "error");
  }
}

/* Questions */

export interface Question {
  title: string;
  body: string;
  confirm: string;
  code?: string | null;
  input?: string;
  value?: string;
  secret?: boolean;
  danger?: boolean;
}

/** Native alert and confirm are not available on every platform, so ask in the page. */
export function ask(question: Question & { input: string }): Promise<string | null>;
export function ask(question: Question): Promise<true | null>;
export function ask({ title, body, code, confirm, input, value, secret, danger }: Question): Promise<string | true | null> {
  const dialog = $<HTMLDialogElement>("#ask");
  $("#ask-title").textContent = title;
  $("#ask-body").textContent = body;
  const codeBox = $("#ask-code");
  codeBox.hidden = !code;
  codeBox.textContent = code ?? "";
  const inputBox = $<HTMLInputElement>("#ask-input");
  $("#ask-input-label").hidden = !input;
  $("#ask-input-name").textContent = input ?? "";
  inputBox.type = secret ? "password" : "text";
  inputBox.value = value ?? "";
  const ok = $("#ask-ok");
  ok.textContent = confirm;
  ok.classList.toggle("danger-fill", Boolean(danger));
  dialog.returnValue = "cancel";
  dialog.showModal();
  if (input) inputBox.select();
  return new Promise((resolve) => {
    const onClose = () => {
      // The close event is queued, so one from the previous question can arrive
      // after this dialog has opened again.
      if (dialog.open) return;
      dialog.removeEventListener("close", onClose);
      if (dialog.returnValue !== "ok") resolve(null);
      else resolve(input ? inputBox.value : true);
    };
    dialog.addEventListener("close", onClose);
  });
}

/** Native file pickers on desktop. iOS and Android do not hand out plain paths. */
export const pickers = {
  saveFile: (name: string): Promise<string | null> => saveDialog({ defaultPath: name }),
  openFile: (): Promise<string | null> => openDialog({ multiple: false, directory: false }),
  openFolder: (): Promise<string | null> => openDialog({ multiple: false, directory: true }),
};

/** Saves bytes through the webview's own download, which works where no path can be picked. */
export function downloadBlob(name: string, data: BlobPart, type = "application/octet-stream"): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = element("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function base64ToBytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file."));
    reader.readAsDataURL(file);
  });
}

/* Context menus */

export interface MenuItem {
  label: string;
  icon?: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** `null` draws a separator. */
export function showMenu(x: number, y: number, items: (MenuItem | null)[]): void {
  closeMenu();
  const menu = element("div", "menu");
  menu.id = "context-menu";
  menu.setAttribute("role", "menu");
  for (const item of items) {
    if (!item) {
      menu.append(element("div", "menu-separator"));
      continue;
    }
    const entry = button(item.label, () => {
      closeMenu();
      item.run();
    }, { icon: item.icon ?? "blank", className: `menu-item${item.danger ? " danger" : ""}` });
    entry.setAttribute("role", "menuitem");
    entry.disabled = Boolean(item.disabled);
    menu.append(entry);
  }
  document.body.append(menu);
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`;
  menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  menu.addEventListener("keydown", (event) => {
    const entries = [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const index = entries.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") entries[(index + 1) % entries.length]?.focus();
    else if (event.key === "ArrowUp") entries[(index - 1 + entries.length) % entries.length]?.focus();
    else if (event.key === "Escape") closeMenu();
    else return;
    event.preventDefault();
  });
}

/** Opens a menu under the button that was clicked. */
export function menuBelow(anchor: HTMLElement, items: (MenuItem | null)[]): void {
  const box = anchor.getBoundingClientRect();
  showMenu(box.left, box.bottom + 2, items);
}

function closeMenu(): void {
  document.getElementById("context-menu")?.remove();
}

document.addEventListener("pointerdown", (event) => {
  if (!(event.target as Element).closest?.("#context-menu")) closeMenu();
});
addEventListener("blur", closeMenu);

/* Loading, empty and error states */

export function stateBox(kind: "loading" | "empty" | "error", text: string): HTMLElement {
  const box = element("div", `state-box ${kind}`);
  box.setAttribute("role", kind === "error" ? "alert" : "status");
  if (kind === "loading") box.append(element("span", "spinner"));
  box.append(element("p", "", text));
  return box;
}

/* Preferences that are not secret */

export function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`termix.${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  localStorage.setItem(`termix.${key}`, JSON.stringify(value));
}
