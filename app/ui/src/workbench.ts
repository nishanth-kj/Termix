// The editor area: one or two side-by-side groups, each with its own row of tabs.

import { $, element, icon, iconButton, isMobile } from "./dom";

export interface TabHooks {
  /** Runs every time the tab becomes visible. */
  onShow?: () => void;
  /** Runs when the visible panel changes size. */
  onResize?: () => void;
  /** Return false to keep the tab open, for example to keep unsaved text. */
  beforeClose?: () => Promise<boolean>;
  onClose?: () => void;
  /** What the split button does. Without it the tab moves to the other group. */
  onSplit?: () => void;
}

export interface TabSpec {
  /** Opening a key that is already open focuses that tab instead. */
  key: string;
  kind: string;
  title: string;
  icon: string;
  machineId?: string | null;
  badge?: string;
  /** Builds the panel once, when the tab is first opened. */
  create: (panel: HTMLElement, tab: Tab) => TabHooks | void;
}

export interface Tab extends TabHooks {
  key: string;
  kind: string;
  title: string;
  icon: string;
  machineId: string | null;
  badge?: string;
  dirty: boolean;
  panel: HTMLElement;
  header: HTMLElement;
  group: Group;
}

interface Group {
  root: HTMLElement;
  strip: HTMLElement;
  body: HTMLElement;
  tabs: Tab[];
  active: Tab | null;
}

const groupsRoot = $("#groups");
const watermark = $("#watermark");
const groups: Group[] = [];
let focused: Group | null = null;
let nextId = 0;
const listeners = new Set<() => void>();

export function onActiveChange(listener: () => void): void {
  listeners.add(listener);
}

function notify(): void {
  watermark.hidden = allTabs().length > 0;
  groupsRoot.classList.toggle("split", groups.length > 1);
  for (const group of groups) group.root.classList.toggle("focused", group === focused && groups.length > 1);
  for (const listener of listeners) listener();
}

const allTabs = (): Tab[] => groups.flatMap((group) => group.tabs);
const findTab = (key: string): Tab | undefined => allTabs().find((tab) => tab.key === key);
export const activeTab = (): Tab | null => focused?.active ?? null;

function createGroup(): Group {
  const root = element("section", "editor-group");
  const bar = element("div", "tab-bar");
  const strip = element("div", "tab-strip");
  strip.setAttribute("role", "tablist");
  strip.setAttribute("aria-label", "Open editors");
  strip.addEventListener("keydown", (event) => onStripKey(group, event));
  strip.addEventListener("wheel", (event) => {
    // A mouse wheel scrolls the tab row sideways, as in the editor.
    if (event.deltaY && !event.deltaX) strip.scrollLeft += event.deltaY;
  }, { passive: true });
  const actions = element("div", "tab-actions");
  actions.append(iconButton("split", "Split editor right", () => splitActive(group), "split-button desktop-only"));
  bar.append(strip, actions);
  const body = element("div", "group-body");
  root.append(bar, body);
  const group: Group = { root, strip, body, tabs: [], active: null };
  root.addEventListener("pointerdown", () => {
    if (focused !== group) {
      focused = group;
      notify();
    }
  }, true);
  new ResizeObserver(() => group.active?.onResize?.()).observe(body);
  groupsRoot.append(root);
  groups.push(group);
  return group;
}

function targetGroup(where: "focused" | "other"): Group {
  if (where === "other" && !isMobile()) {
    const other = groups.find((group) => group !== focused);
    return other ?? createGroup();
  }
  return focused ?? groups[0] ?? createGroup();
}

function renderHeader(tab: Tab): void {
  const { header } = tab;
  const label = element("span", "tab-label", tab.title);
  const parts: Node[] = [icon(tab.icon), label];
  if (tab.badge) parts.push(element("span", "tab-badge", tab.badge));
  const close = iconButton("close", `Close ${tab.title}`, (event) => {
    event.stopPropagation();
    void closeTab(tab);
  }, "tab-close");
  close.tabIndex = -1;
  parts.push(close);
  header.replaceChildren(...parts);
  header.title = tab.title;
  header.classList.toggle("dirty", tab.dirty);
}

export function openTab(spec: TabSpec, where: "focused" | "other" = "focused"): Tab {
  const existing = findTab(spec.key);
  if (existing) {
    activate(existing);
    return existing;
  }
  const group = targetGroup(where);
  const id = `tab-${++nextId}`;
  const panel = element("section", "tab-panel");
  panel.id = `${id}-panel`;
  panel.dataset.kind = spec.kind;
  if (spec.machineId) panel.dataset.machine = spec.machineId;
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", id);
  panel.hidden = true;
  const header = element("div", "tab");
  header.id = id;
  header.dataset.kind = spec.kind;
  header.setAttribute("role", "tab");
  header.setAttribute("aria-controls", panel.id);
  const tab: Tab = {
    key: spec.key,
    kind: spec.kind,
    title: spec.title,
    icon: spec.icon,
    machineId: spec.machineId ?? null,
    badge: spec.badge,
    dirty: false,
    panel,
    header,
    group,
  };
  header.addEventListener("click", () => activate(tab));
  header.addEventListener("auxclick", (event) => {
    if (event.button === 1) void closeTab(tab);
  });
  header.addEventListener("mousedown", (event) => {
    // Stops the middle button from starting autoscroll.
    if (event.button === 1) event.preventDefault();
  });
  renderHeader(tab);
  group.tabs.push(tab);
  group.strip.append(header);
  group.body.append(panel);
  Object.assign(tab, spec.create(panel, tab) ?? {});
  activate(tab);
  return tab;
}

function activate(tab: Tab, focusPanel = true): void {
  const { group } = tab;
  group.active = tab;
  focused = group;
  for (const other of group.tabs) {
    const active = other === tab;
    other.header.classList.toggle("active", active);
    other.header.setAttribute("aria-selected", String(active));
    other.header.tabIndex = active ? 0 : -1;
    other.panel.hidden = !active;
  }
  tab.header.scrollIntoView({ block: "nearest", inline: "nearest" });
  document.body.dataset.view = "editor";
  notify();
  tab.onShow?.();
  if (focusPanel && !tab.panel.contains(document.activeElement)) {
    tab.panel.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }
}

/** Updates the title, badge or unsaved dot of an open tab. */
export function refreshTab(tab: Tab): void {
  renderHeader(tab);
  notify();
}

function detach(tab: Tab): void {
  const { group } = tab;
  const index = group.tabs.indexOf(tab);
  group.tabs.splice(index, 1);
  tab.header.remove();
  tab.panel.remove();
  if (group.active === tab) {
    group.active = null;
    const next = group.tabs[Math.min(index, group.tabs.length - 1)];
    if (next) activate(next, false);
  }
  if (group.tabs.length === 0 && groups.length > 1) {
    group.root.remove();
    groups.splice(groups.indexOf(group), 1);
    if (focused === group) focused = groups[0] ?? null;
    if (focused?.active) activate(focused.active, false);
  }
}

async function closeTab(tab: Tab, force = false): Promise<boolean> {
  if (!force && tab.beforeClose && !(await tab.beforeClose())) return false;
  if (!allTabs().includes(tab)) return true;
  detach(tab);
  tab.onClose?.();
  notify();
  return true;
}

/** Closes every tab that matches, without asking about unsaved work. */
export function closeTabsWhere(match: (tab: Tab) => boolean): void {
  for (const tab of allTabs().filter(match)) void closeTab(tab, true);
}

function moveToOtherGroup(tab: Tab): void {
  const from = tab.group;
  const to = groups.find((group) => group !== from) ?? createGroup();
  detach(tab);
  tab.group = to;
  to.tabs.push(tab);
  to.strip.append(tab.header);
  to.body.append(tab.panel);
  activate(tab);
}

function splitActive(group: Group): void {
  const tab = group.active;
  if (!tab) return;
  focused = group;
  if (tab.onSplit) tab.onSplit();
  else if (group.tabs.length > 1 || groups.length > 1) moveToOtherGroup(tab);
}

export function splitFocused(): void {
  if (focused) splitActive(focused);
}

export function cycleTabs(step: 1 | -1): void {
  const group = focused;
  if (!group || group.tabs.length < 2 || !group.active) return;
  const index = group.tabs.indexOf(group.active);
  activate(group.tabs[(index + step + group.tabs.length) % group.tabs.length]);
}

export function closeActiveTab(): void {
  const tab = activeTab();
  if (tab) void closeTab(tab);
}

function onStripKey(group: Group, event: KeyboardEvent): void {
  const current = group.tabs.findIndex((tab) => tab.header === document.activeElement);
  if (current < 0) return;
  let next = current;
  if (event.key === "ArrowRight") next = (current + 1) % group.tabs.length;
  else if (event.key === "ArrowLeft") next = (current - 1 + group.tabs.length) % group.tabs.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = group.tabs.length - 1;
  else if (event.key === "Enter" || event.key === " ") {
    activate(group.tabs[current]);
  } else if (event.key === "Delete") {
    void closeTab(group.tabs[current]);
  } else return;
  event.preventDefault();
  group.tabs[next]?.header.focus();
}

createGroup();
focused = groups[0];
notify();
