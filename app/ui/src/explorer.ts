// The Machines side bar: a filterable tree grouped like the saved machines.

import type { Machine } from "./api";
import { addMachine, localMenu, machineMenu, openThisDevice } from "./actions";
import { statusOf } from "./dashboard";
import { $, element, icon, iconButton, menuBelow, readStored, showMenu, stateBox, writeStored, type MenuItem } from "./dom";
import { openOverview } from "./overview";
import { LOCAL, machines, machinesError, on } from "./state";
import { hasLiveShell, openTerminal } from "./terminal";
import { activeTab, onActiveChange } from "./workbench";

const tree = $("#machine-list");
const search = $<HTMLInputElement>("#machine-search");
const collapsed = new Set(readStored<string[]>("explorer.collapsed", []));
const FAVORITES = "\u0000favorites";
const UNGROUPED = "\u0000ungrouped";

function matches(machine: Machine, query: string): boolean {
  if (!query) return true;
  const haystack = [machine.name, machine.host, machine.username, machine.group ?? "", ...machine.tags].join(" ").toLowerCase();
  return query.split(/\s+/).every((word) => haystack.includes(word));
}

function dotFor(machine: Machine): HTMLElement {
  const status = machine.connected || hasLiveShell(machine.id) ? "live" : statusOf(machine);
  const dot = element("span", `status-dot ${status}`);
  dot.title = status === "live" ? "Connected" : status === "failed" ? "The last port test failed" : "Not connected";
  return dot;
}

function openMenu(row: HTMLElement, items: (MenuItem | null)[], event?: MouseEvent): void {
  if (event) {
    event.preventDefault();
    showMenu(event.clientX, event.clientY, items);
  } else {
    menuBelow(row, items);
  }
}

function treeRow(id: string, label: string, detail: string, leading: Element, items: () => (MenuItem | null)[], open: () => void): HTMLElement {
  const row = element("div", "tree-row");
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-level", "2");
  row.dataset.machine = id;
  row.tabIndex = -1;
  row.title = detail ? `${label} — ${detail}` : label;
  const more = iconButton("more", `More actions for ${label}`, (event) => {
    event.stopPropagation();
    openMenu(more, items());
  });
  const terminal = iconButton("terminal", `Open a terminal on ${label}`, (event) => {
    event.stopPropagation();
    openTerminal(id);
  }, "desktop-only");
  const actions = element("span", "row-actions");
  actions.append(terminal, more);
  row.append(leading, element("span", "row-name", label), element("span", "row-detail", detail), actions);
  row.addEventListener("click", open);
  row.addEventListener("contextmenu", (event) => openMenu(row, items(), event));
  row.addEventListener("keydown", (event) => {
    if (event.key === "Enter") open();
    else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(row, items());
    else return;
    event.preventDefault();
  });
  return row;
}

function machineRow(machine: Machine): HTMLElement {
  return treeRow(machine.id, machine.name, `${machine.username}@${machine.host}`, dotFor(machine), () => machineMenu(machine), () => openOverview(machine.id));
}

function section(key: string, title: string, rows: HTMLElement[], forceOpen: boolean): HTMLElement {
  const box = element("div", "tree-group");
  box.setAttribute("role", "group");
  const open = forceOpen || !collapsed.has(key);
  const head = element("div", "tree-head");
  head.setAttribute("role", "treeitem");
  head.setAttribute("aria-level", "1");
  head.setAttribute("aria-expanded", String(open));
  head.tabIndex = -1;
  head.append(icon(open ? "chevron-down" : "chevron-right"), element("span", "", title), element("span", "count", String(rows.length)));
  const toggle = (expand = !open) => {
    if (expand) collapsed.delete(key);
    else collapsed.add(key);
    writeStored("explorer.collapsed", [...collapsed]);
    render();
    tree.querySelector<HTMLElement>(`.tree-head[data-key="${CSS.escape(key)}"]`)?.focus();
  };
  head.dataset.key = key;
  head.addEventListener("click", () => toggle());
  head.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") toggle();
    else if (event.key === "ArrowLeft" && open) toggle(false);
    else if (event.key === "ArrowRight" && !open) toggle(true);
    else return;
    event.preventDefault();
  });
  box.append(head);
  if (open) box.append(...rows);
  return box;
}

function groupedSections(list: Machine[], filtering: boolean): HTMLElement[] {
  const sections: HTMLElement[] = [];
  const favorites = list.filter((machine) => machine.favorite);
  if (favorites.length > 0) sections.push(section(FAVORITES, "Favorites", favorites.map(machineRow), filtering));
  const groups = new Map<string, Machine[]>();
  for (const machine of list) {
    const key = machine.group || UNGROUPED;
    groups.set(key, [...(groups.get(key) ?? []), machine]);
  }
  const keys = [...groups.keys()].sort((a, b) => (a === UNGROUPED ? 1 : b === UNGROUPED ? -1 : a.localeCompare(b)));
  for (const key of keys) {
    const title = key === UNGROUPED ? "Ungrouped" : key;
    // With no groups at all a single "Ungrouped" header would only add noise.
    if (keys.length === 1 && key === UNGROUPED) sections.push(...(groups.get(key) ?? []).map(machineRow));
    else sections.push(section(key, title, (groups.get(key) ?? []).map(machineRow), filtering));
  }
  return sections;
}

function render(): void {
  const focusedId = (document.activeElement as HTMLElement | null)?.closest?.("#sidebar .tree-row")?.getAttribute("data-machine");
  const query = search.value.trim().toLowerCase();
  const local = treeRow(LOCAL, "This device", "Local shell and metrics", icon("laptop"), localMenu, openThisDevice);
  local.id = "this-device";
  local.classList.add("local-row");
  if (machinesError) {
    tree.replaceChildren(local, stateBox("error", machinesError));
    return;
  }
  const sorted = [...machines].sort((a, b) => a.name.localeCompare(b.name));
  const visible = sorted.filter((machine) => matches(machine, query));
  const rows: HTMLElement[] = [local, ...groupedSections(visible, Boolean(query))];
  if (machines.length === 0) rows.push(element("p", "side-empty", "None saved yet."));
  else if (visible.length === 0) rows.push(element("p", "side-empty", `No machine matches “${search.value}”.`));
  tree.replaceChildren(...rows);
  markActive();
  const focusable = tree.querySelector<HTMLElement>(`.tree-row[data-machine="${CSS.escape(focusedId ?? "")}"]`);
  (focusable ?? tree.querySelector<HTMLElement>(".tree-row.active") ?? tree.querySelector<HTMLElement>(".tree-row, .tree-head"))?.setAttribute("tabindex", "0");
  focusable?.focus();
}

function markActive(): void {
  const id = activeTab()?.machineId;
  for (const row of tree.querySelectorAll<HTMLElement>(".tree-row")) {
    const active = row.dataset.machine === id;
    row.classList.toggle("active", active);
    row.setAttribute("aria-selected", String(active));
  }
}

/** Up and down move between visible rows, as in any tree. */
tree.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
  const rows = [...tree.querySelectorAll<HTMLElement>(".tree-row, .tree-head")];
  const index = rows.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
  event.preventDefault();
  for (const row of rows) row.tabIndex = -1;
  rows[next].tabIndex = 0;
  rows[next].focus();
});

search.addEventListener("input", render);
search.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    search.value = "";
    render();
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    tree.querySelector<HTMLElement>(".tree-row")?.focus();
  }
});
$("#add-machine").addEventListener("click", addMachine);

export function focusSearch(): void {
  search.focus();
  search.select();
}

on("machines", render);
on("sessions", render);
onActiveChange(markActive);
render();
