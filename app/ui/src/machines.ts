// Adding, editing and removing saved machines.

import { invoke, messageOf, type Machine, type MachineInput } from "./api";
import { $, ask, element, field, toast } from "./dom";
import { groupsInUse, loadMachines, machineById, sessionCredentials } from "./state";
import { closeMachineTerminals } from "./terminal";
import { closeTabsWhere } from "./workbench";

const dialog = $<HTMLDialogElement>("#machine-dialog");
const form = $<HTMLFormElement>("#machine-form");
const formStatus = $("#machine-status");
let editing: string | null = null;
let afterSave: ((machine: Machine) => void) | null = null;

const notes = () => form.elements.namedItem("notes") as HTMLTextAreaElement;

/** Opens the dialog empty for a new machine, or filled in to edit one. */
export function openMachineDialog(machine?: Machine, onSaved?: (machine: Machine) => void): void {
  form.reset();
  editing = machine?.id ?? null;
  afterSave = onSaved ?? null;
  formStatus.textContent = "";
  $("#machine-dialog-title").textContent = machine ? `Edit ${machine.name}` : "Add a machine";
  $("#machine-submit").textContent = machine ? "Save changes" : "Save machine";
  $("#group-options").replaceChildren(...groupsInUse().map((group) => Object.assign(element("option"), { value: group })));
  if (machine) {
    field(form, "name").value = machine.name;
    field(form, "host").value = machine.host;
    field(form, "port").value = String(machine.port);
    field(form, "username").value = machine.username;
    field(form, "group").value = machine.group ?? "";
    field(form, "tags").value = machine.tags.join(", ");
    notes().value = machine.notes;
    field(form, "persistentShell").checked = machine.persistent_shell;
  }
  dialog.showModal();
  field(form, "name").focus();
}

function readForm(): MachineInput {
  const text = (name: string) => field(form, name).value.trim();
  return {
    name: text("name"),
    host: text("host"),
    port: Number(text("port")) || 22,
    username: text("username"),
    group: text("group") || null,
    tags: text("tags").split(",").map((tag) => tag.trim()).filter(Boolean),
    notes: notes().value.trim(),
    persistentShell: field(form, "persistentShell").checked,
  };
}

$("#machine-cancel").addEventListener("click", () => dialog.close());
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = readForm();
  try {
    const saved = editing
      ? await invoke<Machine>("update_machine", { id: editing, machine: input })
      : await invoke<Machine>("add_machine", { machine: input });
    dialog.close();
    await loadMachines();
    toast(editing ? `Updated ${saved.name}` : `Saved ${saved.name}`);
    afterSave?.(saved);
  } catch (error) {
    formStatus.textContent = messageOf(error);
  }
});

export async function setFavorite(machine: Machine, favorite: boolean): Promise<void> {
  try {
    await invoke("set_favorite", { id: machine.id, favorite });
    await loadMachines();
  } catch (error) {
    toast(messageOf(error), "error");
  }
}

export async function disconnectMachine(machine: Machine): Promise<void> {
  closeMachineTerminals(machine.id);
  try {
    await invoke("disconnect_machine", { id: machine.id });
    await loadMachines();
    toast(`Disconnected from ${machine.name}`);
  } catch (error) {
    toast(messageOf(error), "error");
  }
}

export async function deleteMachine(machine: Machine): Promise<boolean> {
  const yes = await ask({
    title: `Delete ${machine.name}?`,
    body: "This removes the saved host, its saved password or key and its forwards from this device. Nothing changes on the machine.",
    confirm: "Delete",
    danger: true,
  });
  if (!yes) return false;
  try {
    closeMachineTerminals(machine.id);
    closeTabsWhere((tab) => tab.machineId === machine.id);
    await invoke("delete_machine", { id: machine.id });
    sessionCredentials.delete(machine.id);
    await loadMachines();
    toast(`Deleted ${machine.name}`);
    return true;
  } catch (error) {
    toast(messageOf(error), "error");
    return false;
  }
}

/** Runs a "forget" command and reports it. */
export async function forget(command: "forget_password" | "forget_key" | "forget_host", id: string, done: string): Promise<void> {
  try {
    await invoke(command, { id });
    if (command !== "forget_host") sessionCredentials.delete(id);
    await loadMachines();
    toast(done);
  } catch (error) {
    toast(messageOf(error), "error");
  }
}

export async function forgetHostKey(id: string): Promise<void> {
  const machine = machineById(id);
  if (!machine) return;
  const yes = await ask({
    title: "Forget this host key?",
    body: "Do this only if the server's key really changed. You will be asked to verify the new one.",
    code: machine.pinned_fingerprint,
    confirm: "Forget it",
    danger: true,
  });
  if (yes) await forget("forget_host", id, "Host key forgotten");
}
