import "@xterm/xterm/css/xterm.css";
import "./app.css";

import { addMachine, openThisDevice } from "./actions";
import { invoke } from "./api";
import { openConfigSync } from "./configsync";
import { openDashboard, refreshAll } from "./dashboard";
import { $, isMobile, pickers, readStored, writeStored } from "./dom";
import { focusSearch } from "./explorer";
import { currentFolder, openFiles } from "./files";
import { openForwards, refreshForwards } from "./forwards";
import { openMonitor } from "./monitor";
import { openOverview } from "./overview";
import { openPalette, setCommands, type Command } from "./palette";
import { openRun } from "./run";
import { renderSettings, toggleTheme } from "./settings";
import { LOCAL, loadMachines, machineById, machines, on, sessionCredentials } from "./state";
import "./statusbar";
import { openSupport } from "./support";
import { activeSession, hasLiveShell, openTerminal } from "./terminal";
import { activeTab, closeActiveTab, cycleTabs, onActiveChange, openTab, splitFocused } from "./workbench";

/* Views that are a single tab */

function openSettings(): void {
  openTab({ key: "settings", kind: "settings", title: "Settings", icon: "gear", create: (panel) => renderSettings(panel) });
}

/** Phones and narrow windows show either the list or the editor, not both. */
const narrow = matchMedia("(max-width: 720px)");
const compact = (): boolean => document.body.classList.contains("compact");
function applyCompact(): void {
  document.body.classList.toggle("compact", isMobile() || narrow.matches);
  markActivity();
}
narrow.addEventListener("change", applyCompact);

function showMachines(): void {
  if (compact()) document.body.dataset.view = "list";
  else document.body.classList.toggle("sidebar-hidden");
  markActivity();
}

const openers: Record<string, () => void> = {
  dashboard: openDashboard,
  machines: showMachines,
  forwards: () => openForwards(),
  sync: openConfigSync,
  settings: openSettings,
  support: openSupport,
};

function markActivity(): void {
  const kind = activeTab()?.kind;
  const listShown = compact() ? document.body.dataset.view === "list" : !document.body.classList.contains("sidebar-hidden");
  for (const item of document.querySelectorAll<HTMLElement>(".activity")) {
    const view = item.dataset.view ?? "";
    const active = view === "machines" ? listShown : !(compact() && listShown) && view === kind;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
}

for (const item of document.querySelectorAll<HTMLElement>(".activity")) {
  item.addEventListener("click", () => openers[item.dataset.view ?? ""]?.());
}
onActiveChange(markActivity);

/* Side bar width */

const sash = $("#sash");
function setSidebarWidth(width: number): void {
  const clamped = Math.round(Math.min(560, Math.max(170, width)));
  document.documentElement.style.setProperty("--sidebar-width", `${clamped}px`);
  writeStored("sidebar.width", clamped);
}
setSidebarWidth(readStored("sidebar.width", 260));
sash.addEventListener("pointerdown", (event) => {
  sash.setPointerCapture(event.pointerId);
  const left = $("#sidebar").getBoundingClientRect().left;
  const move = (moved: PointerEvent) => setSidebarWidth(moved.clientX - left);
  sash.classList.add("dragging");
  sash.addEventListener("pointermove", move);
  sash.addEventListener("pointerup", () => {
    sash.removeEventListener("pointermove", move);
    sash.classList.remove("dragging");
  }, { once: true });
});
sash.addEventListener("keydown", (event) => {
  const width = readStored("sidebar.width", 260);
  if (event.key === "ArrowLeft") setSidebarWidth(width - 16);
  else if (event.key === "ArrowRight") setSidebarWidth(width + 16);
});
sash.addEventListener("dblclick", () => setSidebarWidth(260));

/* Status bar shortcuts */

$("#status-target").addEventListener("click", () => {
  const id = activeTab()?.machineId;
  if (id && id !== LOCAL) openOverview(id);
});
$("#status-sessions").addEventListener("click", openThisDevice);
$("#status-forwards").addEventListener("click", () => openForwards());

/* Command palette */

function findMachine(): void {
  document.body.classList.remove("sidebar-hidden");
  if (compact()) document.body.dataset.view = "list";
  markActivity();
  focusSearch();
}

function commands(): Command[] {
  const list: Command[] = [
    { label: "Add machine", run: addMachine },
    { label: "Find a machine", run: findMachine },
    { label: "Open dashboard", run: openDashboard },
    { label: "Refresh dashboard", run: () => {
      openDashboard();
      void refreshAll();
    } },
    { label: "Open forwards", run: () => openForwards() },
    { label: "Sync between devices", run: openConfigSync },
    { label: "Open settings", run: openSettings },
    { label: "What works", run: openSupport },
    { label: "Toggle Dark+ / Light+", run: toggleTheme },
    { label: "Toggle side bar", detail: "Ctrl+B", run: showMachines },
    { label: "Split editor right", detail: "Ctrl+\\", run: splitFocused },
    { label: "Close tab", detail: "Ctrl+W", run: closeActiveTab },
    { label: "This device: monitor", run: () => openMonitor(LOCAL) },
  ];
  if (!isMobile()) list.push({ label: "This device: open local terminal", run: () => openTerminal(LOCAL) });
  for (const machine of machines) {
    const detail = `${machine.username}@${machine.host}`;
    list.push(
      { label: `Connect to ${machine.name}`, detail, run: () => openTerminal(machine.id) },
      { label: `Browse files on ${machine.name}`, detail, run: () => openFiles(machine.id) },
      { label: `Run a command on ${machine.name}`, detail, run: () => openRun(machine.id) },
      { label: `Monitor ${machine.name}`, detail, run: () => openMonitor(machine.id) },
      { label: `Overview of ${machine.name}`, detail, run: () => openOverview(machine.id) },
    );
  }
  return list;
}
setCommands(commands);
$("#open-palette").addEventListener("click", openPalette);

/* Keyboard */

const inTerminal = (): boolean => Boolean((document.activeElement as HTMLElement | null)?.closest(".term-host"));
const inDialog = (): boolean => Boolean(document.querySelector("dialog[open]"));

document.addEventListener("keydown", (event) => {
  const ctrl = event.ctrlKey || event.metaKey;
  if (!ctrl || inDialog()) return;
  const key = event.key.toLowerCase();
  if (event.shiftKey && key === "p") openPalette();
  // In a terminal Ctrl+K, Ctrl+W and Ctrl+B belong to the shell.
  else if (!event.shiftKey && key === "k" && !inTerminal()) openPalette();
  else if (key === "tab") cycleTabs(event.shiftKey ? -1 : 1);
  else if (key === "w" && (event.shiftKey || !inTerminal())) closeActiveTab();
  else if (!event.shiftKey && key === "b" && !inTerminal()) showMachines();
  else if (event.code === "Backslash" && !inTerminal()) splitFocused();
  else return;
  event.preventDefault();
});

/* Start */

on("machines", () => void refreshForwards());

async function start(): Promise<void> {
  try {
    const { mobile } = await invoke<{ mobile: boolean }>("platform");
    document.body.classList.toggle("mobile", mobile);
  } catch {
    // Outside the app there is no backend; the machine list reports that.
  }
  applyCompact();
  await loadMachines();
  openDashboard();
  if (machines.length > 0) void refreshAll();
}

// Only an end-to-end build has this. Native pickers cannot be automated, so the
// tests answer for them, and they read state the page does not show as text.
if (import.meta.env.VITE_TERMIX_E2E) {
  Object.assign(window, {
    termixE2E: {
      pickers,
      invoke,
      activeSession,
      hasLiveShell,
      currentFolder,
      sessionCredentials,
      goToList: () => {
        document.body.dataset.view = "list";
        markActivity();
      },
      currentId: () => activeTab()?.machineId,
      activePanel: () => activeTab()?.panel,
      hasSavedPassword: () => Boolean(machineById(activeTab()?.machineId)?.has_saved_password),
    },
  });
}

void start();
