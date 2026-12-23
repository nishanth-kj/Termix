// Local port forwards: a port on this device's loopback that leads to a port the machine can reach.

import { invoke, messageOf, type Forward } from "./api";
import { withConsent } from "./consent";
import { ask, button, copyText, element, iconButton, stateBox, toast } from "./dom";
import { emit, machineById, machines, machineName, on } from "./state";
import { openTab } from "./workbench";

let forwards: Forward[] = [];
let loadError: string | null = null;

export const runningForwards = (): number => forwards.filter((forward) => forward.running).length;

/** Reads every machine's saved forwards. They are local records, so this is cheap. */
export async function refreshForwards(): Promise<void> {
  try {
    const lists = await Promise.all(machines.map((machine) => invoke<Forward[]>("list_forwards", { id: machine.id })));
    forwards = lists.flat();
    loadError = null;
  } catch (error) {
    loadError = messageOf(error);
  }
  emit("forwards");
}

const address = (forward: Forward): string => `127.0.0.1:${forward.local_port ?? forward.bind_port}`;

async function act(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    toast(messageOf(error), "error");
  }
  await refreshForwards();
}

function forwardRow(forward: Forward): HTMLElement {
  const row = element("div", `forward-row${forward.running ? " running" : ""}`);
  row.dataset.forward = forward.id;
  const dot = element("span", `status-dot${forward.running ? " live" : ""}`);
  dot.setAttribute("aria-hidden", "true");
  const local = !forward.running && forward.bind_port === 0 ? "127.0.0.1:auto" : address(forward);
  const route = element("div", "forward-route");
  route.append(element("code", "", local), element("span", "hint", "→"), element("code", "", `${forward.target_host}:${forward.target_port}`));
  const plural = forward.connections === 1 ? "" : "s";
  const state = element("span", "hint", forward.running ? `Running · ${forward.connections} connection${plural}` : "Stopped");
  const actions = element("div", "row-actions");
  if (forward.running) {
    actions.append(
      iconButton("copy", `Copy ${address(forward)}`, () => void copyText(address(forward))),
      button("Stop", () => void act(() => invoke("stop_forward", { forwardId: forward.id })), { className: "small" }),
    );
  } else {
    const start = () =>
      withConsent(forward.machine_id, ({ credentials, trust }) => invoke<Forward>("start_forward", { forwardId: forward.id, credentials, trust }));
    actions.append(button("Start", () => void act(start), { className: "small primary" }));
  }
  actions.append(
    iconButton("trash", "Remove forward", async () => {
      const yes = await ask({
        title: "Remove this forward?",
        body: "It is stopped first. Nothing changes on the machine.",
        code: `${local} → ${forward.target_host}:${forward.target_port}`,
        confirm: "Remove",
        danger: true,
      });
      if (yes) await act(() => invoke("remove_forward", { forwardId: forward.id }));
    }, "bad-hover"),
  );
  row.append(dot, route, state, actions);
  return row;
}

function labeled(text: string, control: HTMLElement, hint?: string): HTMLLabelElement {
  const label = element("label", "", text);
  label.append(control);
  if (hint) label.append(element("small", "hint", hint));
  return label;
}

function portInput(name: string, value: string, min: number): HTMLInputElement {
  const input = element("input");
  Object.assign(input, { name, type: "number", min: String(min), max: "65535", value, required: true });
  return input;
}

function addForm(preselect: () => string | null): [HTMLFormElement, () => void] {
  const form = element("form", "forward-form");
  const machine = element("select");
  machine.name = "machine";
  machine.required = true;
  const fill = () => {
    const chosen = machine.value || preselect();
    machine.replaceChildren(...machines.map((item) => Object.assign(element("option", "", item.name), { value: item.id, selected: item.id === chosen })));
  };
  fill();
  const stop = on("machines", fill);
  const bind = portInput("bindPort", "0", 0);
  const host = element("input");
  Object.assign(host, { name: "targetHost", value: "127.0.0.1", required: true, spellcheck: false });
  host.setAttribute("autocapitalize", "off");
  const target = portInput("targetPort", "", 1);
  target.placeholder = "5432";
  const submit = element("button", "primary", "Add forward");
  submit.type = "submit";
  form.append(
    labeled("Machine", machine),
    labeled("Local port", bind, "0 picks a free port"),
    labeled("Target host", host, "As the machine sees it"),
    labeled("Target port", target),
    submit,
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await act(async () => {
      await invoke<Forward>("add_forward", { id: machine.value, bindPort: Number(bind.value), targetHost: host.value.trim(), targetPort: Number(target.value) });
      toast("Forward saved. Start it when you need it.");
      target.value = "";
    });
  });
  return [form, stop];
}

function renderList(list: HTMLElement): void {
  if (loadError) return list.replaceChildren(stateBox("error", loadError));
  if (machines.length === 0) return list.replaceChildren(stateBox("empty", "Add a machine first. Forwards go through its SSH connection."));
  if (forwards.length === 0) return list.replaceChildren(stateBox("empty", "No forwards saved yet."));
  const byMachine = new Map<string, Forward[]>();
  for (const forward of forwards) byMachine.set(forward.machine_id, [...(byMachine.get(forward.machine_id) ?? []), forward]);
  list.replaceChildren(
    ...[...byMachine].map(([machineId, items]) => {
      const section = element("section", "forward-group");
      const machine = machineById(machineId);
      const title = machine ? `${machine.name} · ${machine.username}@${machine.host}` : machineName(machineId);
      section.append(element("h2", "section-title", title), ...items.map(forwardRow));
      return section;
    }),
  );
}

let preferred: string | null = null;

export function openForwards(machineId?: string): void {
  if (machineId) preferred = machineId;
  const tab = openTab({
    key: "forwards",
    kind: "forwards",
    title: "Forwards",
    icon: "forward",
    create: (panel) => {
      const list = element("div", "forward-list");
      const [form, stopForm] = addForm(() => preferred);
      list.append(stateBox("loading", "Reading forwards…"));
      const page = element("div", "page narrow");
      page.append(
        element("h1", "", "Port forwards"),
        element(
          "p",
          "hint",
          "A forward listens only on this device's loopback address, 127.0.0.1, so other devices on your network cannot use it. Connections are carried through the machine's SSH connection to the target, which can be the machine itself or anything it can reach.",
        ),
        form,
        list,
      );
      panel.append(page);
      const stopList = on("forwards", () => renderList(list));
      return {
        onShow: () => void refreshForwards(),
        onClose: () => {
          stopForm();
          stopList();
        },
      };
    },
  });
  const select = tab.panel.querySelector<HTMLSelectElement>('select[name="machine"]');
  if (select && machineId) select.value = machineId;
}
