// Moves machines, groups, tags, pinned host keys and forwards between devices,
// encrypted with a passphrase and stored as one file on a machine over SFTP.

import { appErrorOf, invoke, messageOf, type SyncReport, type SyncSettings } from "./api";
import { withConsent } from "./consent";
import { ask, button, copyText, downloadBlob, element, formatDate, stateBox, toast } from "./dom";
import { loadMachines, machines, on } from "./state";
import { openTab } from "./workbench";

function labeled(text: string, control: HTMLElement, className = ""): HTMLLabelElement {
  const label = element("label", className, text);
  label.append(control);
  return label;
}

function checkbox(name: string, text: string): [HTMLLabelElement, HTMLInputElement] {
  const input = element("input");
  input.type = "checkbox";
  input.name = name;
  const label = element("label", "check");
  label.append(input, ` ${text}`);
  return [label, input];
}

function passwordInput(name: string, placeholder: string): HTMLInputElement {
  const input = element("input");
  Object.assign(input, { name, type: "password", autocomplete: "off", placeholder });
  return input;
}

function renderReport(report: SyncReport): HTMLElement {
  const box = element("div", "report");
  const facts: [string, number][] = [
    ["Added", report.added],
    ["Updated", report.updated],
    ["Deleted", report.deleted],
    ["Host keys learned", report.hosts_added],
  ];
  const stats = element("div", "stats");
  for (const [label, value] of facts) {
    const stat = element("div", "stat");
    stat.append(element("small", "", label), element("strong", "", String(value)));
    stats.append(stat);
  }
  box.append(stats);
  if (report.conflicts.length > 0) {
    const group = element("div", "plan-group");
    group.append(element("h2", "", `Conflicts (${report.conflicts.length})`), ...report.conflicts.map((line) => element("p", "", line)));
    box.append(group);
  }
  return box;
}

function syncSection(): [HTMLElement, () => void] {
  const section = element("section", "card-section");
  const host = element("select");
  host.name = "host";
  const path = element("input");
  Object.assign(path, { name: "remotePath", spellcheck: false, placeholder: ".termix/sync.bundle" });
  path.setAttribute("autocapitalize", "off");
  const [secretsLabel, secrets] = checkbox("includeSecrets", "Also sync saved passwords and keys");
  const secretsWarning = element("p", "warning", "Anyone who has the sync file and the passphrase can then sign in to your machines. Use a long passphrase.");
  const passphrase = passwordInput("passphrase", "Needed once on each device");
  const [rememberLabel, remember] = checkbox("rememberPassphrase", "Remember the passphrase on this device, encrypted");
  const saved = element("div", "saved-passphrase");
  const last = element("p", "hint");
  const output = element("div", "sync-report");
  output.setAttribute("role", "status");
  let current: SyncSettings | null = null;

  const fillHosts = () => {
    const chosen = host.value || current?.host_id || "";
    const none = Object.assign(element("option", "", "Choose a machine…"), { value: "" });
    host.replaceChildren(none, ...machines.map((item) => Object.assign(element("option", "", `${item.name} (${item.username}@${item.host})`), { value: item.id, selected: item.id === chosen })));
  };

  const render = (settings: SyncSettings) => {
    current = settings;
    fillHosts();
    host.value = settings.host_id ?? "";
    path.value = settings.remote_path;
    secrets.checked = settings.include_secrets;
    secretsWarning.hidden = !settings.include_secrets;
    last.textContent = `Last synced: ${formatDate(settings.last_synced_at)}`;
    saved.replaceChildren();
    if (settings.has_saved_passphrase) {
      saved.append(
        element("span", "hint", "A passphrase is saved on this device."),
        button("Forget it", async () => {
          await invoke("forget_sync_passphrase").catch((error) => toast(messageOf(error), "error"));
          await load();
        }, { className: "small" }),
      );
    }
  };

  async function load(): Promise<void> {
    try {
      render(await invoke<SyncSettings>("sync_settings"));
    } catch (error) {
      output.replaceChildren(stateBox("error", messageOf(error)));
    }
  }

  async function save(): Promise<void> {
    secretsWarning.hidden = !secrets.checked;
    try {
      render(await invoke<SyncSettings>("set_sync_settings", { hostId: host.value || null, remotePath: path.value.trim(), includeSecrets: secrets.checked }));
    } catch (error) {
      toast(messageOf(error), "error");
    }
  }

  async function syncNow(): Promise<void> {
    if (!host.value) {
      output.replaceChildren(stateBox("error", "Choose the machine that stores the sync file first."));
      return;
    }
    await save();
    let secret: string | null = passphrase.value || null;
    output.replaceChildren(stateBox("loading", "Syncing…"));
    for (;;) {
      try {
        const report = await withConsent(host.value, ({ credentials, trust }) =>
          invoke<SyncReport>("sync_now", { passphrase: secret, rememberPassphrase: remember.checked, credentials, trust }),
        );
        if (report === undefined) {
          output.replaceChildren(stateBox("empty", "Cancelled."));
          return;
        }
        passphrase.value = "";
        output.replaceChildren(element("p", "hint", report.pushed ? "Synced. The merged file was written back." : "Synced."), renderReport(report));
        toast("Sync finished");
        await loadMachines();
        await load();
        return;
      } catch (error) {
        if (appErrorOf(error)?.kind !== "needs_passphrase") {
          output.replaceChildren(stateBox("error", messageOf(error)));
          return;
        }
        secret = await ask({ title: "Sync passphrase", body: "Enter the passphrase every device uses for sync.", input: "Passphrase", secret: true, confirm: "Sync" });
        if (!secret) {
          output.replaceChildren(stateBox("empty", "Cancelled."));
          return;
        }
      }
    }
  }

  host.addEventListener("change", () => void save());
  path.addEventListener("change", () => void save());
  secrets.addEventListener("change", () => void save());
  const stop = on("machines", fillHosts);

  const form = element("div", "form-grid");
  form.append(
    labeled("Machine that stores the sync file", host),
    labeled("Path on that machine", path),
    secretsLabel,
    secretsWarning,
    labeled("Passphrase", passphrase),
    rememberLabel,
    saved,
  );
  const actions = element("div", "button-row");
  actions.append(button("Sync now", () => void syncNow(), { icon: "sync", className: "primary sync-now" }), last);
  section.append(element("h2", "section-title", "Sync through one of your machines"), form, actions, output);
  void load();
  return [section, stop];
}

function textSection(): HTMLElement {
  const section = element("section", "card-section");
  const passphrase = passwordInput("textPassphrase", "Passphrase for the text");
  const [secretsLabel, secrets] = checkbox("textSecrets", "Include saved passwords and keys");
  const text = element("textarea", "code bundle");
  text.rows = 8;
  text.spellcheck = false;
  text.placeholder = "TERMIX-SYNC-1 …";
  text.setAttribute("aria-label", "Encrypted configuration text");
  const output = element("div", "sync-report");
  output.setAttribute("role", "status");

  const needPassphrase = (): string | null => {
    if (passphrase.value) return passphrase.value;
    output.replaceChildren(stateBox("error", "Enter the passphrase first."));
    passphrase.focus();
    return null;
  };

  const exportText = async () => {
    const secret = needPassphrase();
    if (!secret) return;
    try {
      text.value = await invoke<string>("export_config", { passphrase: secret, includeSecrets: secrets.checked });
      text.readOnly = true;
      output.replaceChildren(element("p", "hint", "Copy this text to the other device and import it there with the same passphrase."));
    } catch (error) {
      output.replaceChildren(stateBox("error", messageOf(error)));
    }
  };

  const importText = async () => {
    const secret = needPassphrase();
    if (!secret) return;
    const bundle = text.value.trim();
    if (!bundle) {
      output.replaceChildren(stateBox("error", "Paste the exported text first."));
      return;
    }
    try {
      const report = await invoke<SyncReport>("import_config", { passphrase: secret, bundle });
      output.replaceChildren(element("p", "hint", "Imported."), renderReport(report));
      toast("Import finished");
      await loadMachines();
    } catch (error) {
      output.replaceChildren(stateBox("error", messageOf(error)));
    }
  };

  const actions = element("div", "button-row");
  actions.append(
    button("Export to text", () => void exportText(), { icon: "upload", className: "primary" }),
    button("Copy", () => void copyText(text.value), { icon: "copy", className: "small" }),
    button("Save file", () => downloadBlob("termix-config.txt", text.value, "text/plain"), { icon: "save", className: "small desktop-only" }),
    button("Clear", () => {
      text.value = "";
      text.readOnly = false;
    }, { className: "small" }),
    element("span", "grow"),
    button("Import from text", () => void importText(), { icon: "download" }),
  );
  section.append(
    element("h2", "section-title", "Or move it as text"),
    element("p", "hint", "Export makes an encrypted block of text you can carry any way you like. To import, clear the box, paste the text and enter its passphrase."),
    labeled("Passphrase", passphrase),
    secretsLabel,
    text,
    actions,
    output,
  );
  return section;
}

export function openConfigSync(): void {
  openTab({
    key: "sync",
    kind: "sync",
    title: "Sync",
    icon: "sync",
    create: (panel) => {
      const [sync, stop] = syncSection();
      const page = element("div", "page narrow");
      page.append(
        element("h1", "", "Sync between devices"),
        element(
          "p",
          "lead",
          "Your machines, groups, tags, pinned host keys and saved forwards (and, if you choose, saved passwords and keys) are encrypted on this device with your passphrase, using Argon2id and AES-256-GCM, and stored as one file on a machine you choose, over SFTP. Every device that knows the passphrase pulls that file, merges it with its own list and pushes the result back. The machine only ever sees encrypted bytes.",
        ),
        sync,
        textSection(),
      );
      panel.append(page);
      return { onClose: stop };
    },
  });
}
