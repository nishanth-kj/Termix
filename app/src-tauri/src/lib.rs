//! Tauri shell. The same commands run on Windows, macOS, Linux, iOS, and Android.
//! The window is a webview. SSH and storage stay in the Rust crates.

mod config_sync;
mod files;
mod forwards;
mod pool;
mod session;
mod shell;

use std::path::PathBuf;

use forwards::Forwards;
use pool::Pool;
use session::{AppError, Credentials};
use shell::{ShellEvent, Shells};
use tauri::ipc::Channel;
use tauri::{Manager, State};
use termix_core::{Capability, Machine, NewMachine, Protocol, Support};
use termix_monitor::{sample_local, Sample};
use termix_session::{check_command, remote_metrics, Workspace, PERSISTENT_SHELL_COMMAND};
use termix_sync::{Direction, SyncPlan};

pub(crate) struct AppState {
    workspace: Workspace,
    pool: Pool,
    shells: Shells,
    forwards: Forwards,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    termix_logging::init();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let workspace = Workspace::open(&storage_dir(app.handle())?)?;
            app.manage(AppState {
                workspace,
                pool: Pool::default(),
                shells: Shells::default(),
                forwards: Forwards::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            platform,
            support,
            list_machines,
            add_machine,
            update_machine,
            set_favorite,
            delete_machine,
            forget_host,
            forget_password,
            forget_key,
            validate_key,
            local_metrics,
            machine_metrics,
            probe_machine,
            run_command,
            disconnect_machine,
            files::sftp_list,
            files::sftp_mkdir,
            files::sftp_rename,
            files::sftp_remove,
            files::sftp_download,
            files::sftp_upload,
            files::sftp_read_text,
            files::sftp_write_text,
            files::sftp_read_base64,
            files::sftp_write_base64,
            sync_plan,
            sync_apply,
            forwards::list_forwards,
            forwards::add_forward,
            forwards::remove_forward,
            forwards::start_forward,
            forwards::stop_forward,
            config_sync::sync_settings,
            config_sync::set_sync_settings,
            config_sync::forget_sync_passphrase,
            config_sync::sync_now,
            config_sync::export_config,
            config_sync::import_config,
            open_ssh_shell,
            open_local_shell,
            shell_write,
            shell_resize,
            shell_close
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Termix");
}

/// Desktop shares its data with the CLI. iOS and Android apps may only write
/// inside their own sandbox, which Tauri knows how to find.
fn storage_dir(app: &tauri::AppHandle) -> tauri::Result<PathBuf> {
    if cfg!(any(target_os = "android", target_os = "ios")) {
        app.path().app_local_data_dir()
    } else {
        Ok(termix_storage::data_dir())
    }
}

pub(crate) fn load(state: &AppState, id: &str) -> Result<Machine, AppError> {
    state.workspace.db.resolve(id).map_err(AppError::other)
}

#[tauri::command]
fn platform() -> serde_json::Value {
    let mobile = cfg!(any(target_os = "android", target_os = "ios"));
    serde_json::json!({ "os": std::env::consts::OS, "mobile": mobile })
}

#[derive(serde::Serialize)]
struct SupportRow {
    name: String,
    implemented: bool,
}

#[tauri::command]
fn support() -> Vec<SupportRow> {
    Capability::ALL
        .into_iter()
        .map(|capability| SupportRow {
            name: capability.label().to_string(),
            implemented: capability.support() == Support::Implemented,
        })
        .collect()
}

/* Machines */

#[derive(serde::Serialize)]
struct MachineRow {
    #[serde(flatten)]
    machine: Machine,
    has_saved_password: bool,
    has_saved_key: bool,
    pinned_fingerprint: Option<String>,
    connected: bool,
}

/// What the window sends to add or edit a machine.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MachineInput {
    name: String,
    host: String,
    port: Option<u16>,
    username: String,
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    persistent_shell: bool,
}

impl From<MachineInput> for NewMachine {
    fn from(input: MachineInput) -> Self {
        NewMachine {
            name: input.name,
            host: input.host,
            port: input.port.unwrap_or(22),
            username: input.username,
            protocol: Protocol::Ssh,
            os_hint: None,
            notes: input.notes,
            tags: input.tags,
            group: input.group,
            persistent_shell: input.persistent_shell,
        }
    }
}

#[tauri::command]
fn list_machines(state: State<'_, AppState>) -> Result<Vec<MachineRow>, AppError> {
    let workspace = &state.workspace;
    workspace
        .db
        .list_machines()
        .map_err(AppError::other)?
        .into_iter()
        .map(|machine| {
            Ok(MachineRow {
                has_saved_password: workspace.has_saved_password(&machine)?,
                has_saved_key: workspace.has_saved_key(&machine)?,
                pinned_fingerprint: workspace
                    .db
                    .trusted_fingerprint(&machine.host, machine.port)
                    .map_err(AppError::other)?,
                connected: state.pool.is_connected(machine.id),
                machine,
            })
        })
        .collect()
}

#[tauri::command]
fn add_machine(state: State<'_, AppState>, machine: MachineInput) -> Result<Machine, AppError> {
    state
        .workspace
        .db
        .insert_machine(machine.into())
        .map_err(AppError::other)
}

/// A new address means a new server, so the old connection is closed.
#[tauri::command]
async fn update_machine(
    state: State<'_, AppState>,
    id: String,
    machine: MachineInput,
) -> Result<Machine, AppError> {
    let before = load(&state, &id)?;
    let after = state
        .workspace
        .db
        .update_machine(before.id, machine.into())
        .map_err(AppError::other)?;
    if (before.host.as_str(), before.port, before.username.as_str())
        != (after.host.as_str(), after.port, after.username.as_str())
    {
        close_machine(&state, &before).await?;
    }
    Ok(after)
}

#[tauri::command]
fn set_favorite(state: State<'_, AppState>, id: String, favorite: bool) -> Result<(), AppError> {
    let machine = load(&state, &id)?;
    state
        .workspace
        .db
        .set_favorite(machine.id, favorite)
        .map_err(AppError::other)
}

async fn close_machine(state: &AppState, machine: &Machine) -> Result<(), AppError> {
    let saved = state
        .workspace
        .db
        .forwards(machine.id)
        .map_err(AppError::other)?;
    state.forwards.stop_machine(&saved);
    state.pool.close(machine.id).await;
    Ok(())
}

#[tauri::command]
async fn delete_machine(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let machine = load(&state, &id)?;
    close_machine(&state, &machine).await?;
    state
        .workspace
        .db
        .delete_machine(machine.id)
        .map_err(AppError::other)
}

#[tauri::command]
async fn disconnect_machine(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let machine = load(&state, &id)?;
    close_machine(&state, &machine).await
}

/// Forgetting the key also drops the connection that was verified with it.
#[tauri::command]
async fn forget_host(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let machine = load(&state, &id)?;
    state
        .workspace
        .db
        .forget_host(&machine.host, machine.port)
        .map_err(AppError::other)?;
    close_machine(&state, &machine).await
}

#[tauri::command]
fn forget_password(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let machine = load(&state, &id)?;
    Ok(state.workspace.forget_password(&machine)?)
}

#[tauri::command]
fn forget_key(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let machine = load(&state, &id)?;
    Ok(state.workspace.forget_key(&machine)?)
}

/// Check pasted key text before it is used, so a bad paste is caught early.
#[tauri::command]
fn validate_key(key_text: String, key_passphrase: Option<String>) -> Result<String, AppError> {
    termix_ssh::validate_private_key(
        &key_text,
        key_passphrase.as_deref().filter(|value| !value.is_empty()),
    )
    .map_err(AppError::other)
}

/* Metrics and commands */

#[tauri::command]
async fn local_metrics() -> Result<Sample, AppError> {
    // Sampling sleeps between two CPU readings, so it stays off the async workers.
    tauri::async_runtime::spawn_blocking(sample_local)
        .await
        .map_err(AppError::other)?
        .map_err(AppError::other)
}

#[tauri::command]
async fn machine_metrics(
    state: State<'_, AppState>,
    id: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<Sample, AppError> {
    let machine = load(&state, &id)?;
    let session = state
        .pool
        .get(&state.workspace, &machine, &credentials, trust.as_deref())
        .await?;
    Ok(remote_metrics(&session, &machine.host).await?)
}

#[tauri::command]
async fn probe_machine(state: State<'_, AppState>, id: String) -> Result<String, AppError> {
    let machine = load(&state, &id)?;
    match termix_network::tcp_probe(
        &machine.host,
        machine.port,
        std::time::Duration::from_secs(5),
    )
    .await
    {
        termix_network::Probe::Reachable { elapsed_ms } => {
            Ok(format!("reachable in {elapsed_ms} ms"))
        }
        termix_network::Probe::Unreachable { message } => {
            Err(AppError::other(format!("unreachable: {message}")))
        }
    }
}

#[derive(serde::Serialize)]
struct CommandOutput {
    stdout: String,
    stderr: String,
    exit_code: Option<u32>,
}

#[tauri::command]
async fn run_command(
    state: State<'_, AppState>,
    id: String,
    command: String,
    credentials: Credentials,
    trust: Option<String>,
    confirmed: bool,
) -> Result<CommandOutput, AppError> {
    let machine = load(&state, &id)?;
    // Checked before connecting, so an unconfirmed command never reaches the network.
    let body = check_command(&command, confirmed)?;
    let session = state
        .pool
        .get(&state.workspace, &machine, &credentials, trust.as_deref())
        .await?;
    let result = state
        .workspace
        .run_checked(&session, &machine, &body)
        .await?;
    Ok(CommandOutput {
        stdout: result.stdout,
        stderr: result.stderr,
        exit_code: result.exit_code,
    })
}

/* Folder sync */

fn direction(pull: bool) -> Direction {
    if pull {
        Direction::RemoteToLocal
    } else {
        Direction::LocalToRemote
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn sync_plan(
    state: State<'_, AppState>,
    id: String,
    local: String,
    remote: String,
    pull: bool,
    excludes: Vec<String>,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<SyncPlan, AppError> {
    let (_, _session, sftp) = files::open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    Ok(state
        .workspace
        .plan_sync(&sftp, direction(pull), local.as_ref(), &remote, &excludes)
        .await?)
}

/// The plan is rebuilt here rather than taken from the window, so what is
/// copied always reflects the folders as they are now.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn sync_apply(
    state: State<'_, AppState>,
    id: String,
    local: String,
    remote: String,
    pull: bool,
    excludes: Vec<String>,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<usize, AppError> {
    let (machine, _session, sftp) =
        files::open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    let workspace = &state.workspace;
    let plan = workspace
        .plan_sync(&sftp, direction(pull), local.as_ref(), &remote, &excludes)
        .await?;
    Ok(workspace
        .apply_sync(&machine, &sftp, &plan, local.as_ref(), &remote)
        .await?)
}

/* Terminals */

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn open_ssh_shell(
    state: State<'_, AppState>,
    id: String,
    columns: u32,
    rows: u32,
    credentials: Credentials,
    trust: Option<String>,
    output: Channel<ShellEvent>,
) -> Result<u32, AppError> {
    let machine = load(&state, &id)?;
    let session = state
        .pool
        .get(&state.workspace, &machine, &credentials, trust.as_deref())
        .await?;
    let command = machine.persistent_shell.then_some(PERSISTENT_SHELL_COMMAND);
    state
        .shells
        .start_ssh(session, columns, rows, command, output)
        .await
}

#[tauri::command]
fn open_local_shell(
    state: State<'_, AppState>,
    columns: u16,
    rows: u16,
    output: Channel<ShellEvent>,
) -> Result<u32, AppError> {
    state.shells.start_local(columns, rows, output)
}

#[tauri::command]
fn shell_write(state: State<'_, AppState>, shell: u32, data: String) -> Result<(), AppError> {
    state.shells.write(shell, data)
}

#[tauri::command]
fn shell_resize(
    state: State<'_, AppState>,
    shell: u32,
    columns: u32,
    rows: u32,
) -> Result<(), AppError> {
    state.shells.resize(shell, columns, rows)
}

#[tauri::command]
fn shell_close(state: State<'_, AppState>, shell: u32) {
    state.shells.close(shell);
}
