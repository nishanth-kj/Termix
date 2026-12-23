// Terminal tabs. Each tab owns one shell, so a machine can have many.

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { invoke, messageOf, shellChannel } from "./api";
import { withConsent } from "./consent";
import { button, element, iconButton, showMenu, toast } from "./dom";
import { settings, onSettingsChange, terminalTheme, TERMINAL_FONT } from "./settings";
import { emit, LOCAL, loadMachines, machineById, machineName, on } from "./state";
import { activeTab, openTab, refreshTab, type Tab } from "./workbench";

export interface TerminalSession {
  tab: Tab;
  machineId: string;
  term: Terminal;
  fit: FitAddon;
  shell: number | null;
  connecting: boolean;
  everConnected: boolean;
  /** The person closed it, so it is not reopened by itself. */
  userClosed: boolean;
  /** One automatic reconnect is allowed after a dropped connection. */
  retried: boolean;
  /** Identifies the shell whose output is current, so events from an old one are ignored. */
  token: object;
  status: string;
  failed: boolean;
  ctrl: boolean;
  alt: boolean;
  view: { status: HTMLElement; overlay: HTMLElement; message: HTMLElement; connect: HTMLButtonElement; disconnect: HTMLButtonElement; keys: HTMLElement };
}

const sessions: TerminalSession[] = [];
const counters = new Map<string, number>();

export const hasLiveShell = (machineId: string): boolean => sessions.some((session) => session.machineId === machineId && session.shell !== null);
export const liveShellCount = (): number => sessions.filter((session) => session.shell !== null).length;
const sessionOfTab = (tab: Tab | null): TerminalSession | undefined => sessions.find((session) => session.tab === tab);
export const activeSession = (): TerminalSession | undefined => sessionOfTab(activeTab());

function render(session: TerminalSession): void {
  const { view } = session;
  const live = session.shell !== null;
  const local = session.machineId === LOCAL;
  view.status.textContent = live ? (local ? "Local shell" : `Connected to ${machineName(session.machineId)}`) : session.connecting ? "Connecting…" : "Not connected";
  view.status.classList.toggle("live", live);
  view.disconnect.hidden = !live;
  view.overlay.hidden = live;
  view.message.classList.toggle("failed", session.failed);
  view.message.textContent = session.status || (local ? "Open a shell on this device." : `Open an interactive shell on ${machineName(session.machineId)}.`);
  view.connect.textContent = session.everConnected ? "Reconnect" : local ? "Open shell" : "Connect";
  view.connect.disabled = session.connecting;
}

/* Sending keys, including the sticky Ctrl and Alt of the extra-keys bar */

function write(session: TerminalSession, data: string): void {
  if (session.shell !== null) invoke("shell_write", { shell: session.shell, data }).catch(() => {});
}

function withModifiers(session: TerminalSession, data: string): string {
  let out = data;
  if (session.ctrl && out.length === 1) {
    const code = out.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64);
    else if (out === "?") out = "\x7f";
  }
  if (session.alt) out = `\x1b${out}`;
  if (session.ctrl || session.alt) {
    session.ctrl = false;
    session.alt = false;
    renderModifiers(session);
  }
  return out;
}

function renderModifiers(session: TerminalSession): void {
  for (const key of session.view.keys.querySelectorAll<HTMLElement>("[data-modifier]")) {
    const on = key.dataset.modifier === "ctrl" ? session.ctrl : session.alt;
    key.setAttribute("aria-pressed", String(on));
  }
}

function arrow(session: TerminalSession, letter: string): string {
  // Full-screen programs switch the arrows to application mode.
  return session.term.modes.applicationCursorKeysMode ? `\x1bO${letter}` : `\x1b[${letter}`;
}

function extraKeys(session: TerminalSession): HTMLElement {
  const bar = element("div", "extra-keys");
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Extra keys");
  const keys: [string, string, () => string | null][] = [
    ["Esc", "Escape", () => "\x1b"],
    ["Tab", "Tab", () => "\t"],
    ["Ctrl", "Control, applies to the next key", () => null],
    ["Alt", "Alt, applies to the next key", () => null],
    ["↑", "Up", () => arrow(session, "A")],
    ["↓", "Down", () => arrow(session, "B")],
    ["←", "Left", () => arrow(session, "D")],
    ["→", "Right", () => arrow(session, "C")],
    ["|", "Pipe", () => "|"],
    ["/", "Slash", () => "/"],
    ["-", "Dash", () => "-"],
    ["~", "Tilde", () => "~"],
  ];
  for (const [text, label, sequence] of keys) {
    const key = button(text, () => {
      const data = sequence();
      if (data === null) {
        if (text === "Ctrl") session.ctrl = !session.ctrl;
        else session.alt = !session.alt;
        renderModifiers(session);
      } else {
        write(session, withModifiers(session, data));
      }
    }, { label, className: "key" });
    if (text === "Ctrl" || text === "Alt") {
      key.dataset.modifier = text.toLowerCase();
      key.setAttribute("aria-pressed", "false");
    }
    // Keeps the soft keyboard open: the terminal keeps focus.
    key.addEventListener("pointerdown", (event) => event.preventDefault());
    bar.append(key);
  }
  return bar;
}

/* Clipboard */

async function copySelection(session: TerminalSession): Promise<void> {
  const text = session.term.getSelection();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast("The clipboard is not available here", "error");
  }
}

async function paste(session: TerminalSession): Promise<void> {
  try {
    const text = await navigator.clipboard.readText();
    if (text) session.term.paste(text);
  } catch {
    toast("The clipboard is not available here", "error");
  }
  session.term.focus();
}

/** Shortcuts the app handles even while a terminal has focus. */
const isAppShortcut = (event: KeyboardEvent): boolean =>
  (event.ctrlKey && event.key === "Tab") || (event.ctrlKey && event.shiftKey && (event.code === "KeyP" || event.code === "KeyW"));

function onKey(session: TerminalSession, event: KeyboardEvent): boolean {
  if (event.type !== "keydown") return true;
  const mod = event.ctrlKey || event.metaKey;
  const copy = (mod && event.shiftKey && event.code === "KeyC") || (event.ctrlKey && !event.shiftKey && event.code === "KeyC" && session.term.hasSelection());
  if (copy) {
    event.preventDefault();
    void copySelection(session).then(() => session.term.clearSelection());
    return false;
  }
  if (mod && event.shiftKey && event.code === "KeyV") {
    event.preventDefault();
    void paste(session);
    return false;
  }
  return !isAppShortcut(event);
}

/* Connecting */

function channelFor(session: TerminalSession, token: object) {
  return shellChannel((event) => {
    if (session.token !== token) return;
    if (event.kind === "output") session.term.write(new Uint8Array(event.data));
    else void onShellClosed(session);
  });
}

async function connect(session: TerminalSession): Promise<void> {
  if (session.connecting) return;
  const token = {};
  session.token = token;
  session.connecting = true;
  session.userClosed = false;
  session.failed = false;
  session.status = session.machineId === LOCAL ? "Starting…" : `Connecting to ${machineName(session.machineId)}…`;
  render(session);
  try {
    session.term.reset();
    session.fit.fit();
    const { cols: columns, rows } = session.term;
    const output = () => channelFor(session, token);
    const shell =
      session.machineId === LOCAL
        ? await invoke<number>("open_local_shell", { columns, rows, output: output() })
        : await withConsent(session.machineId, ({ id, credentials, trust }) =>
            invoke<number>("open_ssh_shell", { id, columns, rows, credentials, trust, output: output() }),
          );
    session.status = shell === undefined ? "Cancelled." : "";
    if (shell !== undefined) {
      session.shell = shell;
      session.everConnected = true;
      if (activeTab() === session.tab) session.term.focus();
    }
  } catch (error) {
    session.status = messageOf(error);
    session.failed = true;
  } finally {
    session.connecting = false;
    render(session);
    emit("sessions");
  }
}

function release(session: TerminalSession, status: string): void {
  if (session.shell !== null) invoke("shell_close", { shell: session.shell }).catch(() => {});
  session.shell = null;
  session.token = {};
  session.status = status;
  session.failed = false;
  render(session);
  emit("sessions");
}

async function onShellClosed(session: TerminalSession): Promise<void> {
  release(session, "The session ended.");
  if (session.machineId === LOCAL || session.userClosed || session.retried) return;
  // A shell that exits leaves the pooled connection open. If the connection
  // itself is gone, the network dropped, so try once more.
  await loadMachines();
  if (machineById(session.machineId)?.connected !== false || !sessions.includes(session)) return;
  session.retried = true;
  session.status = "The connection dropped. Reconnecting…";
  render(session);
  await connect(session);
}

function disconnect(session: TerminalSession): void {
  session.userClosed = true;
  release(session, "Disconnected.");
}

function dispose(session: TerminalSession): void {
  session.userClosed = true;
  if (session.shell !== null) invoke("shell_close", { shell: session.shell }).catch(() => {});
  session.term.dispose();
  sessions.splice(sessions.indexOf(session), 1);
  emit("sessions");
}

/* Tabs */

function contextMenu(session: TerminalSession, event: MouseEvent): void {
  event.preventDefault();
  const live = session.shell !== null;
  showMenu(event.clientX, event.clientY, [
    { label: "Copy", icon: "copy", run: () => void copySelection(session), disabled: !session.term.hasSelection() },
    { label: "Paste", icon: "paste", run: () => void paste(session), disabled: !live },
    { label: "Clear", icon: "clear", run: () => session.term.clear() },
    null,
    { label: "Split right", icon: "split", run: () => openTerminal(session.machineId, "other") },
    live
      ? { label: "Disconnect", icon: "disconnect", run: () => disconnect(session) }
      : { label: session.everConnected ? "Reconnect" : "Connect", icon: "plug", run: () => void connect(session) },
  ]);
}

function build(panel: HTMLElement, tab: Tab, machineId: string): TerminalSession {
  const status = element("span", "term-status");
  status.setAttribute("role", "status");
  const bar = element("div", "term-bar");
  const disconnectButton = button("Disconnect", () => disconnect(session), { className: "small term-close" });
  bar.append(
    status,
    element("span", "grow"),
    iconButton("clear", "Clear terminal", () => session.term.clear()),
    iconButton("split", "Split terminal right", () => openTerminal(machineId, "other"), "desktop-only"),
    disconnectButton,
  );
  const host = element("div", "term-host");
  const message = element("p", "term-message");
  const connectButton = button("Connect", () => {
    session.retried = false;
    void connect(session);
  }, { className: "primary term-connect" });
  const overlay = element("div", "term-overlay");
  overlay.append(message, connectButton);
  const body = element("div", "term-body");
  body.append(host, overlay);
  panel.append(bar, body);

  const term = new Terminal({
    cursorBlink: true,
    fontFamily: TERMINAL_FONT,
    fontSize: settings.fontSize,
    scrollback: settings.scrollback,
    theme: terminalTheme(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  const session: TerminalSession = {
    tab, machineId, term, fit,
    shell: null, connecting: false, everConnected: false, userClosed: false, retried: false,
    token: {}, status: "", failed: false, ctrl: false, alt: false,
    view: { status, overlay, message, connect: connectButton, disconnect: disconnectButton, keys: element("div") },
  };
  session.view.keys = extraKeys(session);
  panel.append(session.view.keys);
  term.onData((data) => write(session, withModifiers(session, data)));
  term.onResize(({ cols, rows }) => {
    if (session.shell !== null) invoke("shell_resize", { shell: session.shell, columns: cols, rows }).catch(() => {});
  });
  term.attachCustomKeyEventHandler((event) => onKey(session, event));
  host.addEventListener("contextmenu", (event) => contextMenu(session, event));
  sessions.push(session);
  render(session);
  return session;
}

export function openTerminal(machineId: string, where: "focused" | "other" = "focused"): Tab {
  const count = (counters.get(machineId) ?? 0) + 1;
  counters.set(machineId, count);
  const local = machineId === LOCAL;
  const machine = machineById(machineId);
  return openTab(
    {
      key: `terminal:${machineId}:${count}`,
      kind: "terminal",
      title: `${local ? "Local" : machineName(machineId)} — shell ${count}`,
      icon: "terminal",
      machineId,
      badge: machine?.persistent_shell ? "tmux" : undefined,
      create: (panel, tab) => {
        const created = build(panel, tab, machineId);
        // Opened after the panel is visible, so the first size is right.
        requestAnimationFrame(() => void connect(created));
        return {
          onShow: () => requestAnimationFrame(() => {
            created.fit.fit();
            if (created.shell !== null) created.term.focus();
          }),
          onResize: () => created.fit.fit(),
          onClose: () => dispose(created),
          onSplit: () => openTerminal(machineId, "other"),
        };
      },
    },
    where,
  );
}

export function closeMachineTerminals(machineId: string): void {
  for (const session of sessions.filter((item) => item.machineId === machineId)) disconnect(session);
}

/** Keeps tab badges in step when a machine's persistent shell setting changes. */
function refreshTerminalBadges(): void {
  for (const session of sessions) {
    const badge = machineById(session.machineId)?.persistent_shell ? "tmux" : undefined;
    if (session.tab.badge !== badge) {
      session.tab.badge = badge;
      refreshTab(session.tab);
    }
  }
}

onSettingsChange(() => {
  for (const session of sessions) {
    session.term.options.theme = terminalTheme();
    session.term.options.fontSize = settings.fontSize;
    session.term.options.scrollback = settings.scrollback;
    if (!session.tab.panel.hidden) session.fit.fit();
  }
});

on("machines", refreshTerminalBadges);
