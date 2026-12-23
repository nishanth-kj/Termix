// One-off commands with a transcript and a per-machine history.

import { invoke, messageOf, type CommandOutput } from "./api";
import { withConsent } from "./consent";
import { element, readStored, writeStored } from "./dom";
import { machineName } from "./state";
import { openTab } from "./workbench";

const HISTORY_LIMIT = 100;
const historyKey = (machineId: string) => `history.${machineId}`;

function remember(machineId: string, command: string): string[] {
  const history = readStored<string[]>(historyKey(machineId), []).filter((item) => item !== command);
  history.push(command);
  const trimmed = history.slice(-HISTORY_LIMIT);
  writeStored(historyKey(machineId), trimmed);
  return trimmed;
}

function runEntry(command: string) {
  const run = element("article", "run");
  const head = element("div", "run-head");
  const exit = element("span", "exit", "running");
  head.append(element("code", "", command), exit);
  const out = element("pre", "", "");
  const err = element("pre", "stderr", "");
  run.append(head, out, err);
  const finish = (label: string, className: string) => {
    exit.textContent = label;
    exit.className = `exit ${className}`;
  };
  return { run, out, err, finish };
}

export function openRun(machineId: string): void {
  openTab({
    key: `run:${machineId}`,
    kind: "run",
    title: `${machineName(machineId)} — run`,
    icon: "play",
    machineId,
    create: (panel) => {
      const transcript = element("div", "transcript");
      transcript.setAttribute("role", "log");
      const hint = element("p", "hint", "Each command reports its exit code. Use a terminal for anything interactive. ↑ and ↓ go through earlier commands.");
      transcript.append(hint);

      const form = element("form", "prompt run-form");
      const input = element("input");
      Object.assign(input, { name: "command", placeholder: "uname -a", required: true, spellcheck: false, autocomplete: "off" });
      input.setAttribute("aria-label", "Command");
      input.setAttribute("autocapitalize", "off");
      input.dataset.autofocus = "";
      const submit = element("button", "primary", "Run");
      submit.type = "submit";
      form.append(element("span", "prompt-mark", "$"), input, submit);

      let history = readStored<string[]>(historyKey(machineId), []);
      let cursor = history.length;
      input.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        cursor = Math.max(0, Math.min(history.length, cursor + (event.key === "ArrowUp" ? -1 : 1)));
        input.value = history[cursor] ?? "";
      });

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const command = input.value.trim();
        if (!command) return;
        history = remember(machineId, command);
        cursor = history.length;
        input.value = "";
        hint.remove();
        const entry = runEntry(command);
        transcript.append(entry.run);
        transcript.scrollTop = transcript.scrollHeight;
        try {
          const result = await withConsent(
            machineId,
            ({ id, credentials, trust, confirmed }) => invoke<CommandOutput>("run_command", { id, credentials, trust, confirmed, command }),
            command,
          );
          if (result === undefined) {
            entry.finish("cancelled", "");
          } else {
            entry.out.textContent = result.stdout;
            entry.err.textContent = result.stderr;
            const code = result.exit_code;
            entry.finish(code === null ? "exit unknown" : `exit ${code}`, code === 0 ? "ok" : "bad");
          }
        } catch (error) {
          entry.err.textContent = messageOf(error);
          entry.finish("failed", "bad");
        }
        transcript.scrollTop = transcript.scrollHeight;
      });

      const page = element("div", "console");
      page.append(transcript, form);
      panel.append(page);
      return { onShow: () => input.focus() };
    },
  });
}
