// Everything a person must decide before Termix connects somewhere.

import { appErrorOf, invoke, messageOf, type Credentials, type Machine } from "./api";
import { $, ask, field, pickers } from "./dom";
import { loadMachines, requireMachine, sessionCredentials } from "./state";

const dialog = $<HTMLDialogElement>("#signin-dialog");
const form = $<HTMLFormElement>("#signin-form");
const signinError = $("#signin-error");

$("#signin-pick").addEventListener("click", async () => {
  const path = await pickers.openFile();
  if (path) field(form, "keyPath").value = path;
});

async function readCredentials(): Promise<Credentials | string> {
  const value = (name: string) => field(form, name).value || null;
  const keyText = (form.elements.namedItem("keyText") as HTMLTextAreaElement).value.trim() || null;
  const credentials: Credentials = {
    password: value("password"),
    keyPath: value("keyPath"),
    keyText,
    keyPassphrase: value("keyPassphrase"),
    remember: field(form, "remember").checked,
  };
  if (!credentials.password && !credentials.keyPath && !credentials.keyText) return "Enter a password, choose a key file, or paste a private key.";
  if (keyText) {
    // Checked here so a bad paste or passphrase is reported before connecting.
    try {
      await invoke<string>("validate_key", { keyText, keyPassphrase: credentials.keyPassphrase });
    } catch (error) {
      return `That private key cannot be used: ${messageOf(error)}`;
    }
  }
  return credentials;
}

function askCredentials(machine: Machine, failed: boolean): Promise<Credentials | null> {
  const cancel = $("#signin-cancel");
  form.reset();
  $("#signin-title").textContent = `Sign in to ${machine.name}`;
  $("#signin-body").textContent = `${machine.username}@${machine.host}:${machine.port}`;
  signinError.textContent = failed ? "That did not work. Check the password or key and try again." : "";
  dialog.showModal();
  field(form, "password").focus();
  return new Promise((resolve) => {
    const finish = (value: Credentials | null) => {
      form.removeEventListener("submit", onSubmit);
      cancel.removeEventListener("click", onCancel);
      dialog.removeEventListener("cancel", onCancel);
      dialog.close();
      resolve(value);
    };
    const onCancel = () => finish(null);
    const onSubmit = async (event: SubmitEvent) => {
      event.preventDefault();
      const result = await readCredentials();
      if (typeof result === "string") signinError.textContent = result;
      else finish(result);
    };
    form.addEventListener("submit", onSubmit);
    cancel.addEventListener("click", onCancel);
    dialog.addEventListener("cancel", onCancel);
  });
}

export interface Consent {
  id: string;
  credentials: Credentials;
  trust: string | null;
  confirmed: boolean;
}

const hasSecret = (credentials: Credentials): boolean => Boolean(credentials.password || credentials.keyPath || credentials.keyText);

/**
 * Runs something that connects to a machine and handles whatever the person
 * has to decide: sign-in, a new host key, or a destructive command. A new host
 * key is shown for comparison, and only that exact fingerprint is sent back to
 * be pinned. Consent lasts for this one attempt. Returns undefined if the
 * person declines.
 */
export async function withConsent<T>(machineId: string, action: (consent: Consent) => Promise<T>, command?: string): Promise<T | undefined> {
  const machine = requireMachine(machineId);
  let trust: string | null = null;
  let confirmed = false;
  const stored = sessionCredentials.get(machine.id);
  let credentials: Credentials = stored ? { ...stored, remember: false } : {};
  for (;;) {
    try {
      const result = await action({ id: machine.id, credentials, trust, confirmed });
      if (hasSecret(credentials)) sessionCredentials.set(machine.id, { ...credentials, remember: false });
      // The list shows saved secrets, the pinned key and the live connection.
      await loadMachines();
      return result;
    } catch (error) {
      const failure = appErrorOf(error);
      if (failure?.kind === "needs_credentials") {
        sessionCredentials.delete(machine.id);
        const entered = await askCredentials(machine, failure.failed);
        if (!entered) return undefined;
        credentials = entered;
      } else if (failure?.kind === "host_key_unknown" && !trust) {
        const accepted = await ask({
          title: "Check this host key",
          body: `${machine.name} is new to Termix. Compare this ${failure.algorithm} fingerprint with the server (ssh-keygen -lf /etc/ssh/ssh_host_*.pub). Your password has not been sent.`,
          code: failure.fingerprint,
          confirm: "It matches, trust it",
        });
        if (!accepted) return undefined;
        trust = failure.fingerprint;
      } else if (failure?.kind === "needs_confirmation" && !confirmed) {
        const accepted = await ask({
          title: "This command looks destructive",
          body: "It can delete data or interrupt the machine. This check is a heuristic, so read the command again.",
          code: command,
          confirm: "Run it",
          danger: true,
        });
        if (!accepted) return undefined;
        confirmed = true;
      } else if (failure?.kind === "host_key_changed") {
        throw new Error(`${failure.message}. Someone may be intercepting this connection. If the server was really reinstalled, forget its host key on the machine's Overview tab.`);
      } else {
        throw error;
      }
    }
  }
}

/** Errors a quiet background read can turn into a "Sign in" button. */
export function needsPerson(error: unknown): boolean {
  const kind = appErrorOf(error)?.kind;
  return kind === "needs_credentials" || kind === "host_key_unknown";
}
