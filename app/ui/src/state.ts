// Saved machines and the in-memory session state every view reads.

import { invoke, messageOf, type Credentials, type Machine } from "./api";

/** The id used for this device. It is never a saved machine. */
export const LOCAL = "local";

export let machines: Machine[] = [];
export let machinesError: string | null = null;

/** Passwords and keys typed this session. They only live in memory. */
export const sessionCredentials = new Map<string, Credentials>();

/** Machines whose last reachability test failed. */
export const probeFailed = new Set<string>();

type Topic = "machines" | "sessions" | "forwards";
const listeners = new Map<Topic, Set<() => void>>();

/** Returns a function that stops listening, for tabs that close. */
export function on(topic: Topic, listener: () => void): () => void {
  const set = listeners.get(topic) ?? new Set();
  listeners.set(topic, set);
  set.add(listener);
  return () => set.delete(listener);
}

export function emit(topic: Topic): void {
  for (const listener of listeners.get(topic) ?? []) listener();
}

export function machineById(id: string | null | undefined): Machine | undefined {
  return machines.find((machine) => machine.id === id);
}

export function requireMachine(id: string): Machine {
  const machine = machineById(id);
  if (!machine) throw new Error("That machine is no longer saved.");
  return machine;
}

export function machineName(id: string | null): string {
  if (id === LOCAL) return "This device";
  return machineById(id)?.name ?? "Unknown machine";
}

export async function loadMachines(): Promise<void> {
  try {
    machines = await invoke<Machine[]>("list_machines");
    machinesError = null;
  } catch (error) {
    machinesError = messageOf(error);
  }
  emit("machines");
}

export function groupsInUse(): string[] {
  const names = new Set(machines.map((machine) => machine.group).filter((group): group is string => Boolean(group)));
  return [...names].sort((a, b) => a.localeCompare(b));
}
