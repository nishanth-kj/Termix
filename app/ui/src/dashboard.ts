// A card for every machine with its latest numbers. Reading never asks for
// anything: a card that needs a password or a host key offers "Sign in".

import { addMachine, machineMenu } from "./actions";
import { appErrorOf, invoke, messageOf, type Machine, type Sample } from "./api";
import { needsPerson, withConsent } from "./consent";
import { button, DASH, element, formatPercent, formatUptime, iconButton, menuBelow, stateBox } from "./dom";
import { cpuFraction, formatLoad, formatNetwork, fullestDisk, memoryFraction, meter, systemLine } from "./monitor";
import { loadMachines, machines, machinesError, on, probeFailed, sessionCredentials } from "./state";
import { openOverview } from "./overview";
import { openTab } from "./workbench";

interface CardState {
  loading: boolean;
  sample?: Sample;
  error?: string;
  signIn?: boolean;
  readAt?: Date;
}

const AUTO_REFRESH_MS = 30000;
const cards = new Map<string, CardState>();
let grid: HTMLElement | null = null;
let autoTimer: ReturnType<typeof setInterval> | undefined;

export function statusOf(machine: Machine): "live" | "failed" | "idle" {
  if (machine.connected) return "live";
  return probeFailed.has(machine.id) ? "failed" : "idle";
}

async function probe(machine: Machine): Promise<void> {
  try {
    await invoke<string>("probe_machine", { id: machine.id });
    probeFailed.delete(machine.id);
  } catch {
    probeFailed.add(machine.id);
  }
}

async function readMetrics(machine: Machine, ask: boolean): Promise<void> {
  const state: CardState = { ...(cards.get(machine.id) ?? {}), loading: true };
  cards.set(machine.id, state);
  render();
  try {
    let sample: Sample | undefined;
    if (ask) {
      sample = await withConsent(machine.id, ({ id, credentials, trust }) => invoke<Sample>("machine_metrics", { id, credentials, trust }));
    } else {
      // Saved or already typed credentials only, so nothing pops up.
      const credentials = { ...(sessionCredentials.get(machine.id) ?? {}), remember: false };
      sample = await invoke<Sample>("machine_metrics", { id: machine.id, credentials, trust: null });
    }
    cards.set(machine.id, sample ? { loading: false, sample, readAt: new Date() } : { loading: false, error: "Cancelled.", signIn: true });
  } catch (error) {
    const changed = appErrorOf(error)?.kind === "host_key_changed";
    cards.set(machine.id, {
      loading: false,
      sample: state.sample,
      signIn: needsPerson(error),
      error: needsPerson(error) ? "Sign in to read this machine." : changed ? "The host key changed. Check the machine before trusting it again." : messageOf(error),
    });
  }
  render();
}

export async function refreshAll(): Promise<void> {
  const list = [...machines];
  await Promise.allSettled(list.map(async (machine) => {
    await probe(machine);
    await readMetrics(machine, false);
  }));
  // Reading opens pooled connections, which the list reports.
  await loadMachines();
}

function figure(label: string, value: string, fraction: number | null): HTMLElement {
  const box = element("div", "figure");
  box.append(element("small", "", label), element("strong", "", value));
  box.append(fraction === null ? element("div", "meter empty") : meter(fraction));
  return box;
}

function card(machine: Machine): HTMLElement {
  const state = cards.get(machine.id);
  const sample = state?.sample;
  const node = element("article", `machine-card status-${statusOf(machine)}`);
  node.dataset.machine = machine.id;

  const head = element("header", "card-head");
  const dot = element("span", `status-dot ${statusOf(machine)}`);
  dot.setAttribute("aria-hidden", "true");
  const titles = element("div", "grow");
  const name = button(machine.name, () => openOverview(machine.id), { className: "card-name link", label: `Open ${machine.name}` });
  titles.append(name, element("p", "hint mono", sample ? systemLine(sample) : `${machine.username}@${machine.host}`));
  const more = iconButton("more", `More actions for ${machine.name}`, () => menuBelow(more, machineMenu(machine)));
  head.append(dot, titles, more);
  node.append(head);

  if (sample) {
    const disk = fullestDisk(sample);
    const figures = element("div", "figures");
    figures.append(
      figure("CPU", formatPercent(cpuFraction(sample)), cpuFraction(sample)),
      figure("Memory", formatPercent(memoryFraction(sample)), memoryFraction(sample)),
      figure(disk ? `Disk ${disk.mount}` : "Disk", disk ? formatPercent(disk.used_kib / disk.total_kib) : DASH, disk ? disk.used_kib / disk.total_kib : null),
    );
    const facts = element("dl", "facts");
    const fact = (label: string, value: string) => facts.append(element("dt", "", label), element("dd", "mono", value));
    fact("Network", formatNetwork(sample));
    fact("Load", formatLoad(sample));
    fact("Uptime", sample.uptime_seconds === null ? DASH : formatUptime(sample.uptime_seconds));
    node.append(figures, facts);
  }

  const foot = element("footer", "card-foot");
  if (state?.loading) foot.append(element("span", "spinner"), element("span", "hint", "Reading…"));
  else if (state?.error) foot.append(element("span", "error", state.error));
  else if (state?.readAt) foot.append(element("span", "hint", `Read at ${state.readAt.toLocaleTimeString()}`));
  else foot.append(element("span", "hint", "Not read yet."));
  foot.append(element("span", "grow"));
  if (state?.signIn && !state.loading) foot.append(button("Sign in", () => void readMetrics(machine, true), { className: "small primary" }));
  else if (!state?.loading) foot.append(iconButton("refresh", `Refresh ${machine.name}`, () => void readMetrics(machine, false)));
  node.append(foot);
  return node;
}

function welcome(): HTMLElement {
  const box = element("section", "welcome");
  const logo = element("img");
  Object.assign(logo, { src: "icon.png", alt: "", width: 72, height: 72 });
  box.append(
    logo,
    element("h1", "", "Connect to your first machine"),
    element("p", "hint", "Save a host once, then open terminals, browse files, run commands, and read live metrics from any of your devices."),
    button("Add machine", addMachine, { icon: "plus", className: "primary welcome-add" }),
  );
  return box;
}

function render(): void {
  if (!grid) return;
  if (machinesError) {
    grid.replaceChildren(stateBox("error", machinesError));
    return;
  }
  if (machines.length === 0) {
    grid.replaceChildren(welcome());
    return;
  }
  for (const id of cards.keys()) if (!machines.some((machine) => machine.id === id)) cards.delete(id);
  const ordered = [...machines].sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name));
  grid.replaceChildren(...ordered.map(card));
}

function setAuto(on: boolean): void {
  clearInterval(autoTimer);
  autoTimer = on ? setInterval(() => {
    if (!document.hidden) void refreshAll();
  }, AUTO_REFRESH_MS) : undefined;
}

export function openDashboard(): void {
  openTab({
    key: "dashboard",
    kind: "dashboard",
    title: "Dashboard",
    icon: "dashboard",
    create: (panel) => {
      const header = element("header", "page-header");
      const titles = element("div", "grow");
      titles.append(element("h1", "", "Dashboard"), element("p", "hint", "Every saved machine. Reading uses saved or already entered sign-ins and never asks."));
      const auto = element("input");
      auto.type = "checkbox";
      auto.addEventListener("change", () => setAuto(auto.checked));
      const autoLabel = element("label", "check");
      autoLabel.append(auto, " Refresh every 30 s");
      header.append(titles, autoLabel, button("Refresh all", () => void refreshAll(), { icon: "refresh", className: "small refresh-all" }));
      grid = element("div", "card-grid");
      const page = element("div", "page wide");
      page.append(header, grid);
      panel.append(page);
      const stop = on("machines", render);
      render();
      return {
        onClose: () => {
          stop();
          setAuto(false);
          grid = null;
        },
      };
    },
  });
}
