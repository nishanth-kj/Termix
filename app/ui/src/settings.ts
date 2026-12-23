// Theme and terminal preferences. None of them is secret, so they live in localStorage.

import type { ITheme } from "@xterm/xterm";
import { element, readStored, writeStored } from "./dom";

export type ThemeChoice = "system" | "dark" | "light";

export interface Settings {
  theme: ThemeChoice;
  fontSize: number;
  scrollback: number;
}

const defaults: Settings = { theme: "system", fontSize: 13, scrollback: 5000 };
export const settings: Settings = { ...defaults, ...readStored<Partial<Settings>>("settings", {}) };

const listeners = new Set<() => void>();
export function onSettingsChange(listener: () => void): void {
  listeners.add(listener);
}

const systemDark = matchMedia("(prefers-color-scheme: dark)");

export function resolvedTheme(): "dark" | "light" {
  if (settings.theme === "system") return systemDark.matches ? "dark" : "light";
  return settings.theme;
}

function applyTheme(): void {
  document.documentElement.dataset.theme = resolvedTheme();
}

function updateSettings(change: Partial<Settings>): void {
  Object.assign(settings, change);
  writeStored("settings", settings);
  applyTheme();
  for (const listener of listeners) listener();
}

/** Cycles Dark+ and Light+, which is what the status bar button does. */
export function toggleTheme(): void {
  updateSettings({ theme: resolvedTheme() === "dark" ? "light" : "dark" });
}

systemDark.addEventListener("change", () => {
  if (settings.theme !== "system") return;
  applyTheme();
  for (const listener of listeners) listener();
});
applyTheme();

export const TERMINAL_FONT = '"Cascadia Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace';

/** The default VS Code terminal colors for Dark+ and Light+. */
export function terminalTheme(): ITheme {
  return resolvedTheme() === "dark"
    ? {
        background: "#1e1e1e", foreground: "#cccccc", cursor: "#aeafad", selectionBackground: "#264f78",
        black: "#000000", red: "#cd3131", green: "#0dbc79", yellow: "#e5e510", blue: "#2472c8", magenta: "#bc3fbc", cyan: "#11a8cd", white: "#e5e5e5",
        brightBlack: "#666666", brightRed: "#f14c4c", brightGreen: "#23d18b", brightYellow: "#f5f543", brightBlue: "#3b8eea", brightMagenta: "#d670d6", brightCyan: "#29b8db", brightWhite: "#e5e5e5",
      }
    : {
        background: "#ffffff", foreground: "#333333", cursor: "#333333", selectionBackground: "#add6ff",
        black: "#000000", red: "#cd3131", green: "#00bc00", yellow: "#949800", blue: "#0451a5", magenta: "#bc05bc", cyan: "#0598bc", white: "#555555",
        brightBlack: "#666666", brightRed: "#cd3131", brightGreen: "#14ce14", brightYellow: "#b5ba00", brightBlue: "#0451a5", brightMagenta: "#bc05bc", brightCyan: "#0598bc", brightWhite: "#a5a5a5",
      };
}

/* The Settings tab */

function row(label: string, hint: string, control: HTMLElement): HTMLElement {
  const box = element("div", "setting");
  const text = element("label", "setting-text");
  text.append(element("strong", "", label), element("span", "hint", hint));
  const id = `setting-${label.toLowerCase().replace(/\W+/g, "-")}`;
  control.id = id;
  text.htmlFor = id;
  box.append(text, control);
  return box;
}

function numberInput(value: number, min: number, max: number, onChange: (value: number) => void): HTMLInputElement {
  const input = element("input");
  input.type = "number";
  input.min = String(min);
  input.max = String(max);
  input.value = String(value);
  input.addEventListener("change", () => {
    const parsed = Math.round(Number(input.value));
    const clamped = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value;
    input.value = String(clamped);
    onChange(clamped);
  });
  return input;
}

export function renderSettings(panel: HTMLElement): void {
  const theme = element("select");
  for (const [value, label] of [["system", "Follow the system"], ["dark", "Dark+"], ["light", "Light+"]] as const) {
    const option = element("option", "", label);
    option.value = value;
    option.selected = settings.theme === value;
    theme.append(option);
  }
  theme.addEventListener("change", () => updateSettings({ theme: theme.value as ThemeChoice }));
  onSettingsChange(() => {
    theme.value = settings.theme;
  });

  const page = element("div", "page narrow");
  page.append(
    element("h1", "", "Settings"),
    element("h2", "section-title", "Appearance"),
    row("Color theme", "Dark+ and Light+ match the classic editor themes.", theme),
    element("h2", "section-title", "Terminal"),
    row("Font size", "In pixels, 8 to 32.", numberInput(settings.fontSize, 8, 32, (fontSize) => updateSettings({ fontSize }))),
    row("Scrollback", "Lines each terminal keeps, 500 to 100000.", numberInput(settings.scrollback, 500, 100000, (scrollback) => updateSettings({ scrollback }))),
  );
  panel.append(page);
}
