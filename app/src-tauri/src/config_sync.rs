//! Commands for keeping machines in step between Android and desktop.
//! The rules live in `termix_session::config_sync`; this only gathers inputs.

use tauri::State;
use termix_session::config_sync::{self, SyncReport, DEFAULT_REMOTE_PATH};
use termix_session::{SessionError, SYNC_HOST, SYNC_LAST_AT, SYNC_PATH, SYNC_SECRETS};
use termix_sftp::Sftp;
use zeroize::Zeroizing;

use crate::session::{AppError, Credentials};
use crate::{load, AppState};

/// The bundle may sit on a server for years, so a guessable passphrase is refused.
const MIN_PASSPHRASE: usize = 8;

fn short_passphrase() -> AppError {
    AppError::other(format!(
        "use a passphrase of at least {MIN_PASSPHRASE} characters"
    ))
}

#[derive(serde::Serialize)]
pub struct SyncSettings {
    host_id: Option<String>,
    remote_path: String,
    include_secrets: bool,
    has_saved_passphrase: bool,
    last_synced_at: Option<String>,
}

fn setting(state: &AppState, key: &str) -> Result<Option<String>, AppError> {
    state.workspace.db.setting(key).map_err(AppError::other)
}

fn read_settings(state: &AppState) -> Result<SyncSettings, AppError> {
    // A host that was deleted since it was chosen no longer counts.
    let host_id = setting(state, SYNC_HOST)?.filter(|id| load(state, id).is_ok());
    Ok(SyncSettings {
        host_id,
        remote_path: setting(state, SYNC_PATH)?.unwrap_or_else(|| DEFAULT_REMOTE_PATH.into()),
        include_secrets: setting(state, SYNC_SECRETS)?.as_deref() == Some("true"),
        has_saved_passphrase: state.workspace.saved_sync_passphrase()?.is_some(),
        last_synced_at: setting(state, SYNC_LAST_AT)?,
    })
}

#[tauri::command]
pub fn sync_settings(state: State<'_, AppState>) -> Result<SyncSettings, AppError> {
    read_settings(&state)
}

#[tauri::command]
pub fn set_sync_settings(
    state: State<'_, AppState>,
    host_id: Option<String>,
    remote_path: String,
    include_secrets: bool,
) -> Result<SyncSettings, AppError> {
    let db = &state.workspace.db;
    let host = host_id
        .filter(|id| !id.is_empty())
        .map(|id| load(&state, &id).map(|machine| machine.id.to_string()))
        .transpose()?;
    db.set_setting(SYNC_HOST, host.as_deref())
        .map_err(AppError::other)?;
    db.set_setting(
        SYNC_PATH,
        Some(&config_sync::normalize_remote_path(&remote_path)),
    )
    .map_err(AppError::other)?;
    db.set_setting(
        SYNC_SECRETS,
        Some(if include_secrets { "true" } else { "false" }),
    )
    .map_err(AppError::other)?;
    read_settings(&state)
}

#[tauri::command]
pub fn forget_sync_passphrase(state: State<'_, AppState>) -> Result<(), AppError> {
    Ok(state.workspace.forget_sync_passphrase()?)
}

fn passphrase(state: &AppState, given: Option<String>) -> Result<Zeroizing<String>, AppError> {
    match given.filter(|value| !value.is_empty()) {
        Some(value) if value.chars().count() < MIN_PASSPHRASE => Err(short_passphrase()),
        Some(value) => Ok(Zeroizing::new(value)),
        None => state
            .workspace
            .saved_sync_passphrase()?
            .ok_or_else(|| SessionError::NeedsPassphrase.into()),
    }
}

#[tauri::command]
pub async fn sync_now(
    state: State<'_, AppState>,
    passphrase: Option<String>,
    remember_passphrase: bool,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<SyncReport, AppError> {
    let settings = read_settings(&state)?;
    let host_id = settings
        .host_id
        .ok_or_else(|| AppError::other("choose the machine that stores the sync file first"))?;
    let passphrase = self::passphrase(&state, passphrase)?;
    let machine = load(&state, &host_id)?;
    let session = state
        .pool
        .get(&state.workspace, &machine, &credentials, trust.as_deref())
        .await?;
    let sftp = Sftp::open(&session).await.map_err(AppError::other)?;
    let report = state
        .workspace
        .sync_through(
            &sftp,
            &settings.remote_path,
            &passphrase,
            settings.include_secrets,
        )
        .await?;
    // Saved only after it opened the bundle, so a mistyped passphrase is never kept.
    if remember_passphrase {
        state.workspace.remember_sync_passphrase(&passphrase)?;
    }
    tracing::info!(
        added = report.added,
        updated = report.updated,
        deleted = report.deleted,
        "config sync finished"
    );
    Ok(report)
}

#[tauri::command]
pub fn export_config(
    state: State<'_, AppState>,
    passphrase: String,
    include_secrets: bool,
) -> Result<String, AppError> {
    if passphrase.chars().count() < MIN_PASSPHRASE {
        return Err(short_passphrase());
    }
    let snapshot = state.workspace.snapshot(include_secrets)?;
    Ok(config_sync::seal(&snapshot, &passphrase)?)
}

#[tauri::command]
pub fn import_config(
    state: State<'_, AppState>,
    passphrase: String,
    bundle: String,
) -> Result<SyncReport, AppError> {
    let snapshot = config_sync::open(&bundle, &passphrase)?;
    Ok(state.workspace.merge(&snapshot)?)
}
