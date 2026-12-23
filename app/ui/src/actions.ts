// What can be done with a machine, shared by the explorer, the dashboard and the palette.

import type { Machine } from "./api";
import { isMobile, type MenuItem } from "./dom";
import { openFiles } from "./files";
import { openFolderSync } from "./foldersync";
import { openForwards } from "./forwards";
import { deleteMachine, disconnectMachine, openMachineDialog, setFavorite } from "./machines";
import { openMonitor } from "./monitor";
import { openOverview } from "./overview";
import { openRun } from "./run";
import { LOCAL } from "./state";
import { openTerminal } from "./terminal";

export function addMachine(): void {
  openMachineDialog(undefined, (machine) => openOverview(machine.id));
}

/** Opening this device shows a shell where one exists, otherwise its metrics. */
export function openThisDevice(): void {
  if (isMobile()) openMonitor(LOCAL);
  else openTerminal(LOCAL);
}

export function machineMenu(machine: Machine): (MenuItem | null)[] {
  return [
    { label: "Connect terminal", icon: "terminal", run: () => openTerminal(machine.id) },
    { label: "Browse files", icon: "folder", run: () => openFiles(machine.id) },
    { label: "Run a command", icon: "play", run: () => openRun(machine.id) },
    { label: "Monitor", icon: "pulse", run: () => openMonitor(machine.id) },
    { label: "Forwards", icon: "forward", run: () => openForwards(machine.id) },
    ...(isMobile() ? [] : [{ label: "Folder sync", icon: "swap", run: () => openFolderSync(machine.id) }]),
    null,
    { label: "Overview", icon: "info", run: () => openOverview(machine.id) },
    { label: "Edit", icon: "pencil", run: () => openMachineDialog(machine) },
    {
      label: machine.favorite ? "Remove from favorites" : "Add to favorites",
      icon: machine.favorite ? "star-full" : "star",
      run: () => void setFavorite(machine, !machine.favorite),
    },
    { label: "Disconnect", icon: "disconnect", run: () => void disconnectMachine(machine), disabled: !machine.connected },
    null,
    { label: "Delete", icon: "trash", run: () => void deleteMachine(machine), danger: true },
  ];
}

export function localMenu(): (MenuItem | null)[] {
  return [
    { label: "Open local terminal", icon: "terminal", run: () => openTerminal(LOCAL), disabled: isMobile() },
    { label: "Monitor this device", icon: "pulse", run: () => openMonitor(LOCAL) },
  ];
}
