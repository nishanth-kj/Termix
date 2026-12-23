// The status bar: where the focused tab is connected, and how much is open.

import { $, icon } from "./dom";
import { runningForwards } from "./forwards";
import { onSettingsChange, resolvedTheme, toggleTheme } from "./settings";
import { LOCAL, machineById, on } from "./state";
import { hasLiveShell, liveShellCount } from "./terminal";
import { activeTab, onActiveChange } from "./workbench";

const target = $("#status-target span");
const connection = $("#status-connection");
const sessions = $("#status-sessions");
const forwards = $("#status-forwards");
const theme = $<HTMLButtonElement>("#status-theme");

function render(): void {
  const id = activeTab()?.machineId ?? null;
  const machine = machineById(id);
  if (id === LOCAL) {
    target.textContent = "This device";
    connection.textContent = hasLiveShell(LOCAL) ? "Local shell" : "";
  } else if (machine) {
    target.textContent = `${machine.username}@${machine.host}`;
    const live = machine.connected || hasLiveShell(machine.id);
    connection.textContent = live ? "Connected" : machine.pinned_fingerprint ? "Not connected" : "Host key not verified";
  } else {
    target.textContent = "No machine";
    connection.textContent = "";
  }
  connection.hidden = !connection.textContent;
  const shells = liveShellCount();
  sessions.textContent = `${shells} session${shells === 1 ? "" : "s"}`;
  const running = runningForwards();
  forwards.textContent = `${running} forward${running === 1 ? "" : "s"}`;
  const dark = resolvedTheme() === "dark";
  theme.replaceChildren(icon(dark ? "moon" : "sun"));
  theme.setAttribute("aria-label", dark ? "Switch to Light+" : "Switch to Dark+");
  theme.title = theme.getAttribute("aria-label") ?? "";
}

theme.addEventListener("click", toggleTheme);
on("machines", render);
on("sessions", render);
on("forwards", render);
onActiveChange(render);
onSettingsChange(render);
render();
