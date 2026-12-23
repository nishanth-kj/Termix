// Typed access to the Rust commands in app/src-tauri/src/lib.rs.

import { Channel, invoke as tauriInvoke, isTauri } from "@tauri-apps/api/core";

export interface Machine {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  protocol: "ssh" | "sftp" | "local";
  favorite: boolean;
  notes: string;
  tags: string[];
  group: string | null;
  /** Terminals attach to the tmux session "termix", so they can be continued from another device. */
  persistent_shell: boolean;
  created_at: string;
  updated_at: string;
  last_connected_at: string | null;
  has_saved_password: boolean;
  /** A pasted private key is saved, encrypted. */
  has_saved_key: boolean;
  pinned_fingerprint: string | null;
  /** An open pooled SSH connection exists now. */
  connected: boolean;
}

/** Sent as the `machine` argument of add_machine and update_machine. */
export interface MachineInput {
  name: string;
  host: string;
  port: number;
  username: string;
  group?: string | null;
  tags?: string[];
  notes?: string;
  persistentShell?: boolean;
}

/** Sent with every connecting command. */
export interface Credentials {
  password?: string | null;
  /** Desktop only: a path to a private key file. */
  keyPath?: string | null;
  /** Any platform: a pasted OpenSSH or PEM private key. */
  keyText?: string | null;
  keyPassphrase?: string | null;
  /** After a successful login, save the password or pasted key, encrypted. */
  remember?: boolean;
}

/** Matches `AppError` in session.rs. */
export type AppError =
  | { kind: "host_key_unknown"; message: string; algorithm: string; fingerprint: string }
  | { kind: "host_key_changed"; message: string }
  | { kind: "needs_confirmation"; message: string }
  | { kind: "needs_credentials"; message: string; failed: boolean }
  | { kind: "needs_passphrase"; message: string }
  | { kind: "other"; message: string };

export interface CommandOutput {
  stdout: string;
  stderr: string;
  exit_code: number | null;
}

export interface RemoteEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  modified_unix: number;
}

export interface Listing {
  path: string;
  entries: RemoteEntry[];
}

export interface TextFile {
  content: string;
  size: number;
}

export interface Disk {
  filesystem: string;
  mount: string;
  total_kib: number;
  used_kib: number;
}

export interface Sample {
  source: string;
  cpu_percent: number | null;
  memory_total_bytes: number | null;
  memory_used_bytes: number | null;
  uptime_seconds: number | null;
  disks: Disk[];
  processes: { pid: number; name: string; memory_bytes: number }[];
  network: { rx_bytes_per_sec: number; tx_bytes_per_sec: number; rx_total_bytes: number; tx_total_bytes: number } | null;
  load_average: [number, number, number] | null;
  system: { hostname: string | null; os: string | null; kernel: string | null; arch: string | null; cpu_count: number | null } | null;
}

/** A saved forward definition plus its live state. */
export interface Forward {
  id: string;
  machine_id: string;
  /** 0 picks a free port when started. */
  bind_port: number;
  target_host: string;
  target_port: number;
  running: boolean;
  /** The port actually bound while running. */
  local_port: number | null;
  /** Connections accepted since it started. */
  connections: number;
}

export interface SyncSettings {
  host_id: string | null;
  remote_path: string;
  include_secrets: boolean;
  has_saved_passphrase: boolean;
  last_synced_at: string | null;
}

export interface SyncReport {
  added: number;
  updated: number;
  deleted: number;
  hosts_added: number;
  conflicts: string[];
  pushed: boolean;
}

export interface SyncPlan {
  copies: { relative_path: string; reason: string }[];
  conflicts: string[];
  would_delete: string[];
}

export interface SupportRow {
  name: string;
  implemented: boolean;
}

export type ShellEvent = { kind: "output"; data: number[] } | { kind: "closed" };

export function shellChannel(onEvent: (event: ShellEvent) => void): Channel<ShellEvent> {
  const channel = new Channel<ShellEvent>();
  channel.onmessage = onEvent;
  return channel;
}

export function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    return Promise.reject(new Error("Open this screen inside the Termix app. It is not a website."));
  }
  return tauriInvoke<T>(command, args);
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}

export function appErrorOf(error: unknown): AppError | null {
  return typeof error === "object" && error !== null && "kind" in error ? (error as AppError) : null;
}
