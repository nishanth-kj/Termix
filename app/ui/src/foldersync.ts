// Copies a local folder to a machine or back. Desktop only: it needs local paths.

import { invoke, messageOf, type SyncPlan } from "./api";
import { withConsent } from "./consent";
import { button, element, icon, pickers, stateBox } from "./dom";
import { machineName } from "./state";
import { openTab } from "./workbench";

function planGroup(title: string, note: string, lines: string[]): HTMLElement[] {
  if (lines.length === 0) return [];
  const group = element("div", "plan-group");
  const heading = element("h2", "", `${title} `);
  heading.append(element("small", "", `${lines.length} · ${note}`));
  group.append(heading, ...lines.map((line) => element("p", "mono", line)));
  return [group];
}

function renderPlan(plan: SyncPlan): HTMLElement[] {
  const groups = [
    ...planGroup("Will copy", "newer or missing at the destination", plan.copies.map((copy) => copy.relative_path)),
    ...planGroup("Conflicts", "destination is newer, so these are skipped", plan.conflicts),
    ...planGroup("Only at the destination", "never deleted", plan.would_delete),
  ];
  return groups.length > 0 ? groups : [stateBox("empty", "Already in sync.")];
}

function labeled(text: string, control: HTMLElement, className = ""): HTMLLabelElement {
  const label = element("label", className, text);
  label.append(control);
  return label;
}

function textInput(name: string, value = ""): HTMLInputElement {
  const input = element("input");
  Object.assign(input, { name, value, spellcheck: false, required: name !== "excludes" });
  input.setAttribute("autocapitalize", "off");
  return input;
}

export function openFolderSync(machineId: string): void {
  openTab({
    key: `foldersync:${machineId}`,
    kind: "foldersync",
    title: `${machineName(machineId)} — folder sync`,
    icon: "swap",
    machineId,
    create: (panel) => {
      let pull = false;
      const local = textInput("local");
      const remote = textInput("remote");
      const excludes = textInput("excludes", ".git, node_modules, target");
      const output = element("div", "sync-output");
      output.setAttribute("role", "status");
      const apply = button("Copy files", () => void runApply(), { className: "sync-apply" });
      apply.disabled = true;
      const reset = () => {
        apply.disabled = true;
      };

      const directionText = element("span", "", "Local to remote");
      const direction = button("", () => {
        pull = !pull;
        directionText.textContent = pull ? "Remote to local" : "Local to remote";
        reset();
      }, { className: "direction", label: "Swap direction" });
      direction.append(icon("swap"), directionText);

      const pick = button("Choose…", async () => {
        const folder = await pickers.openFolder();
        if (!folder) return;
        local.value = folder;
        reset();
      }, { className: "sync-pick" });
      const localField = element("span", "with-button");
      localField.append(local, pick);

      const args = () => ({
        local: local.value,
        remote: remote.value,
        pull,
        excludes: excludes.value.split(",").map((name) => name.trim()).filter(Boolean),
      });

      const form = element("form", "sync-form");
      const compare = element("button", "primary", "Compare folders");
      compare.type = "submit";
      const buttons = element("div", "button-row span");
      buttons.append(compare, apply);
      form.append(labeled("Local folder", localField), direction, labeled("Remote folder", remote), labeled("Skip these names", excludes, "span"), buttons);
      form.addEventListener("input", reset);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        apply.disabled = true;
        output.replaceChildren(stateBox("loading", "Comparing folders…"));
        try {
          const plan = await withConsent(machineId, ({ id, credentials, trust }) => invoke<SyncPlan>("sync_plan", { id, credentials, trust, ...args() }));
          if (plan === undefined) {
            output.replaceChildren(stateBox("empty", "Cancelled."));
            return;
          }
          output.replaceChildren(...renderPlan(plan));
          apply.disabled = plan.copies.length === 0;
        } catch (error) {
          output.replaceChildren(stateBox("error", messageOf(error)));
        }
      });

      async function runApply(): Promise<void> {
        apply.disabled = true;
        output.replaceChildren(stateBox("loading", "Copying…"));
        try {
          const copied = await withConsent(machineId, ({ id, credentials, trust }) => invoke<number>("sync_apply", { id, credentials, trust, ...args() }));
          output.replaceChildren(element("p", "hint", copied === undefined ? "Cancelled." : `Copied ${copied} file(s). Nothing was deleted.`));
        } catch (error) {
          output.replaceChildren(stateBox("error", messageOf(error)));
        }
      }

      const page = element("div", "page narrow");
      page.append(
        element("h1", "", "Folder sync"),
        element("p", "hint", "Files are copied and never deleted. A newer file at the destination is left alone."),
        form,
        output,
      );
      panel.append(page);
      return {};
    },
  });
}
