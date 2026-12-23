// The honest list of what is implemented and what is not.

import { invoke, messageOf, type SupportRow } from "./api";
import { element, icon, stateBox } from "./dom";
import { openTab } from "./workbench";

function group(rows: SupportRow[], title: string, on: boolean): HTMLElement {
  const box = element("div", "support-group");
  box.append(element("h2", "section-title", title));
  for (const row of rows.filter((item) => item.implemented === on)) {
    const line = element("div", `support-row${on ? " on" : ""}`);
    line.append(icon(on ? "check" : "minus"), element("span", "", row.name));
    box.append(line);
  }
  return box;
}

export function openSupport(): void {
  openTab({
    key: "support",
    kind: "support",
    title: "What works",
    icon: "info",
    create: (panel) => {
      const list = element("div", "support-list");
      list.append(stateBox("loading", "Reading the list…"));
      const page = element("div", "page narrow");
      page.append(element("h1", "", "What works"), element("p", "hint", "Unfinished protocols stay on this list. They are never shown as connected."), list);
      panel.append(page);
      invoke<SupportRow[]>("support")
        .then((rows) => list.replaceChildren(group(rows, "Working now", true), group(rows, "Not implemented yet", false)))
        .catch((error) => list.replaceChildren(stateBox("error", messageOf(error))));
      return {};
    },
  });
}
