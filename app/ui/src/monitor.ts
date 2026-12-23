// Live metrics for one machine, and the helpers the dashboard shares.

import { invoke, messageOf, type Disk, type Sample } from "./api";
import { withConsent } from "./consent";
import { button, DASH, element, formatBytes, formatPercent, formatRate, formatUptime, stateBox } from "./dom";
import { LOCAL, machineName } from "./state";
import { openTab } from "./workbench";

/** Virtual filesystems say nothing about real capacity. */
const VIRTUAL_FILESYSTEMS = ["tmpfs", "devtmpfs", "overlay", "squashfs", "udev"];

function realDisks(sample: Sample): Disk[] {
  return sample.disks.filter((disk) => disk.total_kib > 0 && !VIRTUAL_FILESYSTEMS.some((name) => disk.filesystem.includes(name)));
}

export function fullestDisk(sample: Sample): Disk | null {
  const fraction = (disk: Disk) => disk.used_kib / disk.total_kib;
  return realDisks(sample).reduce<Disk | null>((top, disk) => (!top || fraction(disk) > fraction(top) ? disk : top), null);
}

export function memoryFraction(sample: Sample): number | null {
  const { memory_used_bytes: used, memory_total_bytes: total } = sample;
  return used !== null && total !== null && total > 0 ? used / total : null;
}

export const cpuFraction = (sample: Sample): number | null => (sample.cpu_percent === null ? null : sample.cpu_percent / 100);

export const formatLoad = (sample: Sample): string => sample.load_average?.map((value) => value.toFixed(2)).join("  ") ?? DASH;

export const formatNetwork = (sample: Sample): string =>
  sample.network ? `↓ ${formatRate(sample.network.rx_bytes_per_sec)}  ↑ ${formatRate(sample.network.tx_bytes_per_sec)}` : DASH;

export function systemLine(sample: Sample): string {
  const system = sample.system;
  const parts = [system?.os, system?.hostname].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : DASH;
}

/** `warn` is for real capacity. A process bar is only relative to the largest one. */
export function meter(fraction: number, warn = true): HTMLElement {
  const bar = element("div", "meter");
  bar.setAttribute("role", "presentation");
  const level = !warn ? "" : fraction >= 0.9 ? "high" : fraction >= 0.75 ? "mid" : "";
  const fill = element("i", level);
  fill.style.width = `${Math.min(100, Math.max(0, fraction * 100)).toFixed(1)}%`;
  bar.append(fill);
  return bar;
}

function stat(label: string, value: string, fraction: number | null, note?: string): HTMLElement {
  const box = element("div", "stat");
  box.append(element("small", "", label), element("strong", "", value));
  if (fraction !== null) box.append(meter(fraction));
  if (note) box.append(element("span", "", note));
  return box;
}

function group(title: string, rows: HTMLElement[]): HTMLElement {
  const box = element("div", "metric-group");
  box.append(element("h2", "", title), ...rows);
  return box;
}

function metricRow(label: string, bar: HTMLElement | null, value: string, mono = false): HTMLElement {
  const row = element("div", "metric-row");
  row.append(element("span", mono ? "mono" : "", label));
  row.append(bar ?? element("span"));
  row.append(element("span", "value", value));
  return row;
}

function renderSample(sample: Sample): HTMLElement[] {
  const memory = memoryFraction(sample);
  const cpu = cpuFraction(sample);
  const stats = element("div", "stats");
  stats.append(
    stat("CPU", formatPercent(cpu), cpu, sample.system?.cpu_count ? `${sample.system.cpu_count} cores` : undefined),
    stat(
      "Memory",
      formatPercent(memory),
      memory,
      memory !== null ? `${formatBytes(sample.memory_used_bytes ?? 0)} of ${formatBytes(sample.memory_total_bytes ?? 0)}` : undefined,
    ),
    stat("Network", sample.network ? formatRate(sample.network.rx_bytes_per_sec + sample.network.tx_bytes_per_sec) : DASH, null, sample.network ? formatNetwork(sample) : undefined),
    stat("Load average", formatLoad(sample), null, sample.load_average ? "1, 5 and 15 minutes" : undefined),
    stat("Uptime", sample.uptime_seconds === null ? DASH : formatUptime(sample.uptime_seconds), null),
  );
  const parts: HTMLElement[] = [stats];
  const system = sample.system;
  if (system) {
    const facts: [string, string | number | null][] = [
      ["Hostname", system.hostname],
      ["Operating system", system.os],
      ["Kernel", system.kernel],
      ["Architecture", system.arch],
      ["CPU cores", system.cpu_count],
    ];
    const details = element("dl", "details");
    for (const [label, value] of facts) details.append(element("dt", "", label), element("dd", "", value === null ? DASH : String(value)));
    parts.push(group("System", [details]));
  }
  if (sample.network) {
    const { rx_total_bytes: rx, tx_total_bytes: tx } = sample.network;
    parts.push(group("Network", [metricRow("Received", null, `${formatRate(sample.network.rx_bytes_per_sec)} · ${formatBytes(rx)} total`), metricRow("Sent", null, `${formatRate(sample.network.tx_bytes_per_sec)} · ${formatBytes(tx)} total`)]));
  }
  const disks = realDisks(sample);
  if (disks.length > 0) {
    parts.push(group("Disks", disks.map((disk) => metricRow(disk.mount, meter(disk.used_kib / disk.total_kib), `${formatBytes(disk.used_kib * 1024)} of ${formatBytes(disk.total_kib * 1024)}`, true))));
  }
  if (sample.processes.length > 0) {
    const largest = sample.processes[0].memory_bytes || 1;
    parts.push(group("Largest processes by memory", sample.processes.map((process) => metricRow(process.name, meter(process.memory_bytes / largest, false), formatBytes(process.memory_bytes)))));
  }
  return parts;
}

export function openMonitor(machineId: string): void {
  const local = machineId === LOCAL;
  openTab({
    key: `monitor:${machineId}`,
    kind: "monitor",
    title: `${local ? "This device" : machineName(machineId)} — monitor`,
    icon: "pulse",
    machineId,
    create: (panel) => {
      const source = element("p", "hint grow metrics-source");
      source.setAttribute("role", "status");
      const body = element("div", "metrics");
      const refresh = async () => {
        source.textContent = "Reading…";
        if (!body.firstChild) body.append(stateBox("loading", "Reading metrics…"));
        try {
          const sample = local
            ? await invoke<Sample>("local_metrics")
            : await withConsent(machineId, ({ id, credentials, trust }) => invoke<Sample>("machine_metrics", { id, credentials, trust }));
          if (sample === undefined) {
            source.textContent = "Cancelled.";
            return;
          }
          const origin = local ? "From this device's operating system" : "From /proc over SSH";
          source.textContent = `${origin}, ${new Date().toLocaleTimeString()}`;
          body.replaceChildren(...renderSample(sample));
        } catch (error) {
          source.textContent = "";
          body.replaceChildren(stateBox("error", messageOf(error)));
        }
      };
      const toolbar = element("div", "toolbar");
      toolbar.append(source, button("Refresh", () => void refresh(), { icon: "refresh", className: "small metrics-refresh" }));
      const page = element("div", "page");
      page.append(toolbar, body);
      panel.append(page);
      return { onShow: () => void refresh() };
    },
  });
}
