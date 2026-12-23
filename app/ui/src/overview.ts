// A machine's details, its tools and the things that can be forgotten.

import { invoke, messageOf, type Machine } from "./api";
import { button, element, formatDate } from "./dom";
import { openFiles } from "./files";
import { openFolderSync } from "./foldersync";
import { openForwards } from "./forwards";
import { deleteMachine, disconnectMachine, forget, forgetHostKey, openMachineDialog, setFavorite } from "./machines";
import { openMonitor } from "./monitor";
import { openRun } from "./run";
import { emit, machineById, on, probeFailed } from "./state";
import { openTerminal } from "./terminal";
import { openTab, refreshTab } from "./workbench";

function details(machine: Machine): HTMLElement {
  const rows: [string, string, string?][] = [
    ["Address", `${machine.host}:${machine.port}`, "mono"],
    ["Username", machine.username, "mono"],
    ["Group", machine.group ?? "Ungrouped"],
    ["Tags", machine.tags.length > 0 ? machine.tags.join(", ") : "None"],
    machine.pinned_fingerprint
      ? ["Host key", machine.pinned_fingerprint, "mono"]
      : ["Host key", "Not verified yet. You will be asked to compare it the first time you connect.", "unverified"],
    ["Password", machine.has_saved_password ? "Saved, encrypted on this device" : "Not saved"],
    ["Private key", machine.has_saved_key ? "Saved, encrypted on this device" : "Not saved"],
    ["Terminal", machine.persistent_shell ? "Persistent (tmux session “termix”)" : "Plain shell"],
    ["Connection", machine.connected ? "Open" : "Closed"],
    ["Last connected", formatDate(machine.last_connected_at)],
  ];
  if (machine.notes) rows.push(["Notes", machine.notes, "notes"]);
  const list = element("dl", "details overview-details");
  list.append(...rows.flatMap(([label, value, className]) => [element("dt", "", label), element("dd", className ?? "", value)]));
  return list;
}

function manageRow(title: string, text: string, action: HTMLButtonElement): HTMLElement {
  const row = element("div", "manage-row");
  const words = element("div");
  words.append(element("strong", "", title), element("p", "", text));
  row.append(words, action);
  return row;
}

function render(page: HTMLElement, machine: Machine): void {
  const status = element("p", "hint overview-status");
  status.setAttribute("role", "status");

  const header = element("header", "page-header");
  const titles = element("div", "grow");
  titles.append(element("h1", "machine-title", machine.name), element("p", "mono hint", `${machine.username}@${machine.host}:${machine.port}`));
  const state = element("span", `pill machine-state ${machine.pinned_fingerprint ? "ok" : "warn"}`, machine.pinned_fingerprint ? "Host key verified" : "Not verified yet");
  const star = button("", () => void setFavorite(machine, !machine.favorite), {
    icon: machine.favorite ? "star-full" : "star",
    label: machine.favorite ? "Remove from favorites" : "Add to favorites",
    className: `icon-button favorite${machine.favorite ? " on" : ""}`,
  });
  header.append(titles, state, star, button("Edit", () => openMachineDialog(machine), { icon: "pencil", className: "small" }));

  const tools = element("div", "button-row");
  tools.append(
    button("Open terminal", () => openTerminal(machine.id), { icon: "terminal", className: "primary overview-terminal" }),
    button("Browse files", () => openFiles(machine.id), { icon: "folder" }),
    button("Run a command", () => openRun(machine.id), { icon: "play" }),
    button("Monitor", () => openMonitor(machine.id), { icon: "pulse" }),
    button("Forwards", () => openForwards(machine.id), { icon: "forward" }),
    button("Folder sync", () => openFolderSync(machine.id), { icon: "swap", className: "desktop-only" }),
    button("Test port", async () => {
      status.textContent = "Testing…";
      try {
        const result = await invoke<string>("probe_machine", { id: machine.id });
        probeFailed.delete(machine.id);
        status.textContent = `The port accepted a connection (${result}). That does not prove the machine is healthy.`;
      } catch (error) {
        probeFailed.add(machine.id);
        status.textContent = messageOf(error);
      }
      emit("sessions");
    }, { icon: "link", className: "overview-probe" }),
  );

  const forgetHost = button("Forget host key", () => void forgetHostKey(machine.id), { className: "forget-host" });
  forgetHost.disabled = !machine.pinned_fingerprint;
  const forgetPassword = button("Forget password", () => void forget("forget_password", machine.id, "Saved password removed"), { className: "forget-password" });
  forgetPassword.disabled = !machine.has_saved_password;
  const forgetKey = button("Forget key", () => void forget("forget_key", machine.id, "Saved key removed"), { className: "forget-key" });
  forgetKey.disabled = !machine.has_saved_key;
  const disconnect = button("Disconnect", () => void disconnectMachine(machine), { className: "disconnect" });
  disconnect.disabled = !machine.connected;

  const manage = element("div", "danger-zone");
  manage.append(
    element("h2", "section-title", "Manage"),
    manageRow("Connection", "Closes its terminals, file transfers and forwards.", disconnect),
    manageRow("Host key", "Forget it only if the server's key really changed.", forgetHost),
    manageRow("Saved password", "Encrypted on this device.", forgetPassword),
    manageRow("Saved private key", "Encrypted on this device.", forgetKey),
    manageRow("Remove machine", "Nothing changes on the machine itself.", button("Delete", () => void deleteMachine(machine), { className: "danger delete-machine" })),
  );
  page.replaceChildren(header, details(machine), tools, status, manage);
}

export function openOverview(machineId: string): void {
  const machine = machineById(machineId);
  if (!machine) return;
  openTab({
    key: `overview:${machineId}`,
    kind: "overview",
    title: machine.name,
    icon: "server",
    machineId,
    create: (panel, tab) => {
      const page = element("div", "page narrow");
      panel.append(page);
      render(page, machine);
      const stop = on("machines", () => {
        const latest = machineById(machineId);
        if (!latest) return;
        // Keeps any status line the person is reading unless something changed.
        const status = page.querySelector(".overview-status")?.textContent ?? "";
        render(page, latest);
        const line = page.querySelector(".overview-status");
        if (line) line.textContent = status;
        if (tab.title !== latest.name) {
          tab.title = latest.name;
          refreshTab(tab);
        }
      });
      return { onClose: stop };
    },
  });
}
