// The command palette: every action and every machine, found by typing a few letters.

import { $, element } from "./dom";

export interface Command {
  label: string;
  detail?: string;
  run: () => void;
}

const dialog = $<HTMLDialogElement>("#palette");
const input = $<HTMLInputElement>("#palette-input");
const list = $("#palette-list");
let source: () => Command[] = () => [];
let shown: Command[] = [];
let selected = 0;

/** Scores letters found in order, preferring word starts and runs. Null means no match. */
function fuzzyScore(query: string, text: string): number | null {
  if (!query) return 0;
  const haystack = text.toLowerCase();
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const char of query.toLowerCase()) {
    if (char === " ") continue;
    const index = haystack.indexOf(char, from);
    if (index < 0) return null;
    if (index === previous + 1) score += 3;
    if (index === 0 || /[\s\-—:@/.]/.test(haystack[index - 1])) score += 2;
    score -= (index - from) * 0.05;
    previous = index;
    from = index + 1;
  }
  return score;
}

function render(): void {
  const query = input.value.trim();
  shown = source()
    .map((command) => ({ command, score: fuzzyScore(query, `${command.label} ${command.detail ?? ""}`) }))
    .filter((item): item is { command: Command; score: number } => item.score !== null)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.command);
  selected = Math.min(selected, Math.max(0, shown.length - 1));
  list.replaceChildren(
    ...shown.map((command, index) => {
      const option = element("li", index === selected ? "selected" : "");
      option.id = `palette-option-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(index === selected));
      option.append(element("span", "", command.label));
      if (command.detail) option.append(element("small", "", command.detail));
      option.addEventListener("click", () => choose(index));
      return option;
    }),
  );
  if (shown.length === 0) list.append(element("li", "empty", "No matching commands"));
  input.setAttribute("aria-activedescendant", shown.length > 0 ? `palette-option-${selected}` : "");
  list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}

function choose(index: number): void {
  const command = shown[index];
  dialog.close();
  command?.run();
}

input.addEventListener("input", () => {
  selected = 0;
  render();
});
input.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") selected = Math.min(shown.length - 1, selected + 1);
  else if (event.key === "ArrowUp") selected = Math.max(0, selected - 1);
  else if (event.key === "Enter") return choose(selected);
  else return;
  event.preventDefault();
  render();
});
dialog.addEventListener("click", (event) => {
  // A click on the backdrop lands on the dialog itself.
  if (event.target === dialog) dialog.close();
});

export function setCommands(commands: () => Command[]): void {
  source = commands;
}

export function openPalette(): void {
  if (dialog.open) return;
  input.value = "";
  selected = 0;
  render();
  dialog.showModal();
  input.focus();
}
