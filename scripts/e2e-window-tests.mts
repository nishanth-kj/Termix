// The steps run inside the real Termix window. See e2e-windows.mts.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Harness {
  info: { port: string; fingerprint: string; password: string; files: string };
  work: string;
  check: (name: string, condition: unknown, detail?: string) => void;
  until: <T>(what: string, read: () => T | Promise<T>, timeout?: number) => Promise<NonNullable<T>>;
  sleep: (ms: number) => Promise<void>;
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
  run: (expression: string) => Promise<any>;
  screenshot: (name: string) => Promise<void>;
}

export async function windowTests({ info, work, check, until, sleep, send, run, screenshot }: Harness): Promise<void> {
  const js = JSON.stringify;
  const text = (selector: string): Promise<string> => run(`document.querySelector(${js(selector)})?.textContent ?? ""`);
  const click = (selector: string) => run(`document.querySelector(${js(selector)}).click()`);
  const submit = (selector: string) => run(`document.querySelector(${js(selector)}).requestSubmit()`);
  const isOpen = (selector: string): Promise<boolean> => run(`document.querySelector(${js(selector)}).open`);
  // Selectors inside the focused tab, since many tabs can hold the same kind of view.
  const inTab = (selector: string) => `termixE2E.activePanel()?.querySelector(${js(selector)})`;
  const tabText = (selector: string): Promise<string> => run(`${inTab(selector)}?.textContent ?? ""`);
  const tabClick = (selector: string) => run(`${inTab(selector)}.click()`);

  async function setField(selector: string, value: string, scoped = false) {
    await run(`(() => {
      const field = ${scoped ? inTab(selector) : `document.querySelector(${js(selector)})`};
      field.value = ${js(value)};
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  }

  async function answer(accept: boolean, input?: string) {
    await until("a question", () => isOpen("#ask"));
    const body = `${await text("#ask-title")} ${await text("#ask-code")}`;
    if (input !== undefined) await setField("#ask-input", input);
    await click(accept ? "#ask-ok" : '#ask button[value="cancel"]');
    await until("the question to close", async () => !(await isOpen("#ask")));
    return body;
  }

  async function signIn(password: string, { remember = false } = {}) {
    await until("the sign-in dialog", () => isOpen("#signin-dialog"));
    await setField('#signin-form [name="password"]', password);
    if (remember) await run(`document.querySelector('#signin-form [name="remember"]').checked = true`);
    await submit("#signin-form");
    await until("sign-in to close", async () => !(await isOpen("#signin-dialog")));
  }

  // Opens one of the machine's tools from its "…" menu in the explorer.
  const machineRow = "#machine-list .tree-row:not(.local-row)";
  async function machineMenu(label: string, row = machineRow) {
    await run(`document.querySelector(${js(`${row} [aria-label^="More actions"]`)}).click()`);
    await until(`the ${label} menu item`, () => run(`Boolean(document.querySelector(${js(`#context-menu [aria-label=${js(label)}]`)}))`));
    await click(`#context-menu [aria-label=${js(label)}]`);
  }
  const activeKind = (): Promise<string> => run(`termixE2E.activePanel()?.dataset.kind ?? ""`);
  const focusTab = (kind: string) => click(`.tab[data-kind="${kind}"]`);

  // Native pickers cannot be automated, so the test answers for them.
  const answerPicker = (name: string, value: string) => run(`termixE2E.pickers.${name} = async () => ${js(value)}`);

  const runCommand = async (command: string) => {
    await setField('[name="command"]', command, true);
    await run(`${inTab(".run-form")}.requestSubmit()`);
  };
  const lastRun = (): Promise<string> => run(`[...termixE2E.activePanel().querySelectorAll(".transcript .run")].at(-1)?.textContent ?? ""`);
  const lastRunIs = (fragment: string) => until(`a run with ${fragment}`, async () => (await lastRun()).includes(fragment));
  const overviewState = () => text('.tab-panel[data-kind="overview"] .machine-state');

  // First launch.
  await until("the explorer", async () => (await text("#machine-list")).includes("None saved"));
  check("app: first launch welcomes the person", (await tabText(".welcome")).includes("first machine"));
  check("app: the dashboard is the first tab", (await activeKind()) === "dashboard");
  await screenshot("welcome");

  // Adding a machine. The old form threw after saving, so this guards that regression.
  await tabClick(".welcome-add");
  await until("the machine dialog", () => isOpen("#machine-dialog"));
  await setField('#machine-form [name="name"]', "box");
  await setField('#machine-form [name="host"]', "127.0.0.1");
  await setField('#machine-form [name="port"]', info.port);
  await setField('#machine-form [name="username"]', "ops");
  await screenshot("add-machine");
  await submit("#machine-form");
  await until("the overview", async () => (await tabText(".machine-title")) === "box");
  check("app: saving closes the dialog and opens the machine", !(await isOpen("#machine-dialog")));
  check("app: the explorer lists it", (await text("#machine-list")).includes("ops@127.0.0.1"));
  check("app: a new host is marked unverified", (await overviewState()) === "Not verified yet");
  await screenshot("overview-new");

  // Editing it: groups show up in the explorer.
  await machineMenu("Edit");
  await until("the edit dialog", () => isOpen("#machine-dialog"));
  check("app: the edit dialog is filled in", (await run(`document.querySelector('#machine-form [name="host"]').value`)) === "127.0.0.1");
  await setField('#machine-form [name="group"]', "lab");
  await setField('#machine-form [name="tags"]', "test, local");
  await submit("#machine-form");
  await until("the group", async () => (await text("#machine-list .tree-head")).includes("lab"));
  await setField("#machine-search", "local");
  check("app: the explorer filters by tag", (await text("#machine-list")).includes("ops@127.0.0.1"));
  await setField("#machine-search", "nothing-like-this");
  check("app: the explorer filter hides other machines", !(await text("#machine-list")).includes("ops@127.0.0.1"));
  await setField("#machine-search", "");

  // Sign-in, then the host key, both only when needed.
  await machineMenu("Run a command");
  await until("the run tab", async () => (await activeKind()) === "run");
  await runCommand("uname -a");
  await until("the sign-in dialog", () => isOpen("#signin-dialog"));
  await screenshot("sign-in");
  await click("#signin-cancel");
  await lastRunIs("cancelled");
  check("app: sign-in can be cancelled", true);

  await runCommand("uname -a");
  await signIn("wrong-password");
  await until("the trust question", () => isOpen("#ask"));
  await screenshot("trust-dialog");
  const trustBody = await answer(false);
  check("app: the fingerprint is shown before trusting", trustBody.includes(info.fingerprint), trustBody);
  await lastRunIs("cancelled");
  check("app: declining the key runs nothing", true);

  await runCommand("uname -a");
  await signIn("wrong-password");
  await answer(true);
  await until("sign-in to ask again", () => isOpen("#signin-dialog"));
  check("app: a wrong password asks again and says why", (await text("#signin-error")).includes("did not work"));
  await signIn(info.password);
  await lastRunIs("exit 0");
  check("app: command output and exit code", (await lastRun()).includes("hello"), await lastRun());
  await until("the verified state", async () => (await overviewState()) === "Host key verified");
  check("app: the key is pinned once the login worked", true);

  await runCommand("fail");
  await lastRunIs("exit 3");
  check("app: the password is reused in this session", !(await isOpen("#signin-dialog")));
  check("app: stderr and a failing exit code", (await lastRun()).includes("broken"));

  await runCommand("rm -rf /srv");
  const warning = await answer(false);
  check("app: a destructive command asks first", warning.includes("destructive") && warning.includes("rm -rf /srv"), warning);
  await lastRunIs("cancelled");
  await runCommand("rm -rf /srv");
  await answer(true);
  await lastRunIs("exit 0");
  await runCommand("rm -rf /again");
  check("app: consent does not carry over", (await answer(false)).includes("rm -rf /again"));
  await lastRunIs("cancelled");
  await runCommand("git add .");
  await lastRunIs("git add .");
  await lastRunIs("exit 0");
  check("app: git add runs without a warning", !(await isOpen("#ask")));
  await run(`${inTab('[name="command"]')}.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }))`);
  check("app: the up arrow recalls the last command", (await run(`${inTab('[name="command"]')}.value`)) === "git add .");
  await setField('[name="command"]', "", true);
  await screenshot("commands");

  // Terminal over SSH, surviving a visit to another tab.
  const terminalText = () =>
    run(`(() => { const buffer = termixE2E.activeSession().term.buffer.active; let all = ""; for (let i = 0; i < buffer.length; i++) all += buffer.getLine(i).translateToString(true) + "\\n"; return all; })()`);
  await machineMenu("Connect terminal");
  await until("the SSH terminal", () => run(`termixE2E.hasLiveShell(termixE2E.currentId())`));
  check("app: the terminal says where it is connected", (await tabText(".term-status")).includes("box"));
  await run(`termixE2E.invoke("shell_write", { shell: termixE2E.activeSession().shell, data: "ping-over-ssh" })`);
  await until("the SSH echo", async () => (await terminalText()).includes("ping-over-ssh"));
  check("app: SSH terminal round trip", true);
  await sleep(200);
  await screenshot("terminal-ssh");
  await machineMenu("Overview");
  check("app: the explorer shows a live session", await run(`Boolean(document.querySelector("#machine-list .status-dot.live"))`));
  check("app: the status bar counts the session", (await text("#status-sessions")).startsWith("1 session"));
  await focusTab("terminal");
  check("app: the terminal survives switching tabs", (await terminalText()).includes("ping-over-ssh") && (await run(`termixE2E.hasLiveShell(termixE2E.currentId())`)));
  await tabClick(".term-close");
  await until("the disconnect", async () => (await tabText(".term-status")) === "Not connected");
  check("app: disconnecting offers to reconnect", (await tabText(".term-connect")) === "Reconnect");

  // A local shell on this device.
  await click("#this-device");
  await until("the local shell", () => run(`termixE2E.currentId() === "local" && termixE2E.hasLiveShell("local")`));
  await run(`termixE2E.invoke("shell_write", { shell: termixE2E.activeSession().shell, data: "echo local-marker\\r\\n" })`);
  await until("local shell output", async () => (await terminalText()).includes("local-marker"));
  check("app: local shell on Windows", true);
  await sleep(300);
  await screenshot("terminal-local");
  await tabClick(".term-close");

  // This device: metrics.
  await machineMenu("Monitor this device", "#this-device");
  await until("local metrics", async () => (await tabText(".metrics")).includes("Largest processes"));
  check("app: local metrics include disks and processes", (await tabText(".metrics")).includes("Disks") && (await tabText(".metrics-source")).includes("operating system"));
  await screenshot("monitor");

  // Files.
  await machineMenu("Browse files");
  await until("the first listing", async () => !["", "Loading…"].includes(await tabText(".files-status")));
  await tabClick(".files-go");
  await answer(true, "/");
  await until("the root listing", async () => (await run(`termixE2E.currentFolder()`)) === "/");
  await tabClick(".files-mkdir");
  await answer(true, "from-app");
  await until("the new folder", async () => (await tabText(".file-table")).includes("from-app"));
  check("app: create a remote folder", existsSync(join(info.files, "from-app")));
  writeFileSync(join(work, "send.txt"), "file from the app");
  await answerPicker("openFile", join(work, "send.txt"));
  await tabClick(".files-upload");
  await until("the upload", async () => (await tabText(".file-table")).includes("send.txt"));
  check("app: upload", readFileSync(join(info.files, "send.txt"), "utf8") === "file from the app");
  await screenshot("files");
  const rowAction = (file: string, label: string) => tabClick(`.file-row[data-name=${js(file)}] button[aria-label^=${js(label)}]`);
  await answerPicker("saveFile", join(work, "back.txt"));
  await rowAction("send.txt", "Download");
  await until("the download", async () => (await tabText(".files-status")).startsWith("Downloaded"));
  check("app: download", readFileSync(join(work, "back.txt"), "utf8") === "file from the app");

  // Editing a text file.
  await rowAction("send.txt", "Edit");
  await until("the editor", async () => (await activeKind()) === "editor" && (await run(`${inTab("textarea.code")}.value`)) === "file from the app");
  await setField("textarea.code", "edited in the app", true);
  check("app: an edited file is marked unsaved", await run(`document.querySelector(".tab.active").classList.contains("dirty")`));
  await run(`${inTab("textarea.code")}.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true }))`);
  await until("the save", () => readFileSync(join(info.files, "send.txt"), "utf8") === "edited in the app");
  check("app: Ctrl+S saves the file", !(await run(`document.querySelector(".tab.active").classList.contains("dirty")`)));
  await screenshot("editor");
  await run(`document.querySelector(".tab.active .tab-close").click()`);
  await until("the editor to close", async () => (await activeKind()) === "files");

  await rowAction("send.txt", "Rename");
  await answer(true, "moved.txt");
  await until("the rename", async () => (await tabText(".file-table")).includes("moved.txt"));
  check("app: rename", existsSync(join(info.files, "moved.txt")));
  await rowAction("moved.txt", "Move");
  await answer(true, "/from-app");
  await until("the move", async () => !(await tabText(".file-table")).includes("moved.txt"));
  check("app: move into a folder", existsSync(join(info.files, "from-app", "moved.txt")));
  await tabClick('.file-row[data-name="from-app"] .file-name');
  await until("opening the folder", async () => (await run(`termixE2E.currentFolder()`)) === "/from-app");
  check("app: breadcrumbs follow the folder", (await tabText(".crumbs")).includes("from-app"));
  await until("the moved file", async () => (await tabText(".file-table")).includes("moved.txt"));
  await rowAction("moved.txt", "Delete");
  await answer(false);
  check("app: delete can be declined", existsSync(join(info.files, "from-app", "moved.txt")));
  await rowAction("moved.txt", "Delete");
  await answer(true);
  await until("the delete", async () => !(await tabText(".file-table")).includes("moved.txt"));
  check("app: delete", !existsSync(join(info.files, "from-app", "moved.txt")));
  await tabClick(".files-up");
  await until("going up", async () => (await run(`termixE2E.currentFolder()`)) === "/");
  check("app: folder navigation", true);

  // Remote metrics.
  await machineMenu("Monitor");
  await until("remote metrics", async () => (await tabText(".metrics-source")).includes("/proc"));
  check("app: remote metrics", (await tabText(".metrics")).includes("1 h 1 m"), await tabText(".metrics"));

  // The dashboard reads every machine without asking.
  await click('.activity[data-view="dashboard"]');
  await tabClick(".refresh-all");
  await until("the dashboard card", async () => (await tabText(".machine-card")).includes("CPU"));
  check("app: the dashboard shows the machine's numbers", !(await isOpen("#signin-dialog")));
  await screenshot("dashboard");

  // Folder sync.
  await machineMenu("Folder sync");
  const folder = join(work, "sync-folder");
  mkdirSync(join(folder, "nested"), { recursive: true });
  writeFileSync(join(folder, "nested", "file.txt"), "synced");
  mkdirSync(join(info.files, "site"), { recursive: true });
  writeFileSync(join(info.files, "site", "keep.txt"), "keep");
  await answerPicker("openFolder", folder);
  await tabClick(".sync-pick");
  await until("the picked folder", async () => (await run(`${inTab('[name="local"]')}.value`)) === folder);
  await setField('[name="remote"]', "/site", true);
  await run(`${inTab(".sync-form")}.requestSubmit()`);
  await until("the plan", async () => (await tabText(".sync-output")).includes("Will copy"));
  check("app: the plan lists extras and copies nothing yet", (await tabText(".sync-output")).includes("keep.txt") && !existsSync(join(info.files, "site", "nested")));
  await screenshot("folder-sync");
  await tabClick(".sync-apply");
  await until("the copy", async () => (await tabText(".sync-output")).startsWith("Copied"));
  check("app: sync applied without deleting", readFileSync(join(info.files, "site", "nested", "file.txt"), "utf8") === "synced" && existsSync(join(info.files, "site", "keep.txt")));

  // Forwards are saved locally, so adding and removing needs no connection.
  await click('.activity[data-view="forwards"]');
  await setField('[name="targetPort"]', "5432", true);
  await run(`${inTab(".forward-form")}.requestSubmit()`);
  await until("the saved forward", async () => (await tabText(".forward-list")).includes("127.0.0.1:5432"));
  check("app: a forward can be saved", true);
  await screenshot("forwards");
  await tabClick('.forward-row [aria-label="Remove forward"]');
  await answer(true);
  await until("the forward to go", async () => !(await tabText(".forward-list")).includes("127.0.0.1:5432"));
  check("app: a forward can be removed", true);

  // Saving a password survives forgetting the session's copy.
  await run(`termixE2E.sessionCredentials.clear()`);
  await machineMenu("Run a command");
  await runCommand("uname -a");
  await signIn(info.password, { remember: true });
  await lastRunIs("exit 0");
  await until("the saved state", () => run(`termixE2E.hasSavedPassword()`));
  await run(`termixE2E.sessionCredentials.clear()`);
  await runCommand("uname -r");
  await lastRunIs("uname -r");
  await lastRunIs("exit 0");
  check("app: a saved password signs in without asking", !(await isOpen("#signin-dialog")));
  const stored = readFileSync(join(work, "app", "termix.sqlite")).toString("latin1");
  check("app: the password is not readable in the database", !stored.includes(info.password));

  // Overview.
  await machineMenu("Overview");
  check("app: overview shows the pinned key", (await tabText(".overview-details")).includes(info.fingerprint));
  await tabClick(".overview-probe");
  await until("the port test", async () => (await tabText(".overview-status")).includes("accepted"));
  await screenshot("overview");

  // What works.
  await click('.activity[data-view="support"]');
  await until("the support list", async () => (await tabText(".support-list")).includes("Not implemented yet"));
  check("app: the support list", (await tabText(".support-list")).includes("Folder sync apply"));
  await screenshot("support");

  // Command palette.
  await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "P", code: "KeyP", ctrlKey: true, shiftKey: true, bubbles: true }))`);
  await until("the palette", () => isOpen("#palette"));
  await setField("#palette-input", "overview box");
  check("app: the palette finds a machine", (await text("#palette-list li.selected")).includes("Overview of box"));
  await run(`document.querySelector("#palette-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
  await until("the palette choice", async () => (await activeKind()) === "overview");

  // Light theme.
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await machineMenu("Browse files");
  await until("the listing", async () => (await tabText(".file-table")).includes("from-app"));
  await screenshot("light-files");
  await machineMenu("Overview");
  await screenshot("light-overview");
  check("app: the theme follows the system", (await run(`document.documentElement.dataset.theme`)) === "light");
  await send("Emulation.setEmulatedMedia", { features: [] });

  // A phone-sized window: the list, then one tool at a time with the views at the thumb.
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(250);
  await run(`termixE2E.goToList()`);
  await sleep(250);
  const overflow = () => run(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  check("app: phone list has no sideways scroll", (await overflow()) <= 0);
  await screenshot("phone-list");
  await click(machineRow);
  await sleep(250);
  check("app: choosing a machine opens it full screen", await run(`document.body.dataset.view === "editor" && getComputedStyle(document.querySelector(".sidebar")).display === "none"`));
  await screenshot("phone-overview");
  for (const [kind, label] of [["terminal", "Connect terminal"], ["files", "Browse files"], ["run", "Run a command"], ["monitor", "Monitor"]]) {
    await run(`termixE2E.goToList()`);
    await machineMenu(label);
    await sleep(kind === "monitor" ? 1500 : 500);
    check(`app: phone ${kind} has no sideways scroll`, (await overflow()) <= 0);
    const fits = await run(`(() => { const box = termixE2E.activePanel().getBoundingClientRect(); return box.right <= innerWidth + 1 && box.bottom <= document.querySelector("#activity-bar").getBoundingClientRect().top + 1; })()`);
    check(`app: phone ${kind} fits above the bottom bar`, fits);
    await screenshot(`phone-${kind}`);
  }
  check("app: phone terminals have extra keys", await run(`getComputedStyle(document.querySelector(".tab-panel[data-kind=terminal] .extra-keys")).display !== "none"`));
  await click('.activity[data-view="machines"]');
  check("app: the Machines button returns to the list", await run(`document.body.dataset.view === "list"`));
  await send("Emulation.clearDeviceMetricsOverride");
  await sleep(250);

  // Forgetting and deleting.
  await machineMenu("Overview");
  await tabClick(".forget-password");
  await until("the password to go", () => run(`!termixE2E.hasSavedPassword()`));
  await tabClick(".forget-host");
  await answer(true);
  await until("the key to go", async () => (await overviewState()) === "Not verified yet");
  check("app: forgetting a key returns to unverified", true);
  await tabClick(".delete-machine");
  await answer(true);
  await until("the machine to go", async () => (await text("#machine-list")).includes("None saved"));
  check("app: delete closes the machine's tabs", !(await run(`Boolean(document.querySelector(".tab-panel[data-machine]:not([data-machine=local])"))`)));
  check("app: the dashboard welcomes again", Boolean(await run(`document.querySelector(".welcome")`)));
}
