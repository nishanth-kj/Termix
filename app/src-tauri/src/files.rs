//! SFTP commands. Each one opens an SFTP channel on the machine's pooled
//! connection, which is cheap; the SSH handshake happens only once.

use std::sync::Arc;

use base64::Engine;
use tauri::State;
use termix_core::Machine;
use termix_sftp::{RemoteEntry, Sftp};
use termix_ssh::SshSession;

use crate::session::{AppError, Credentials};
use crate::{load, AppState};

/// The editor holds the whole file, so it stays small.
const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;
/// Mobile transfers cross the IPC bridge as base64 in one message.
const MAX_INLINE_BYTES: u64 = 64 * 1024 * 1024;

pub async fn open_sftp(
    state: &AppState,
    id: &str,
    credentials: &Credentials,
    trust: Option<&str>,
) -> Result<(Machine, Arc<SshSession>, Sftp), AppError> {
    let machine = load(state, id)?;
    let session = state
        .pool
        .get(&state.workspace, &machine, credentials, trust)
        .await?;
    let sftp = Sftp::open(&session).await.map_err(AppError::other)?;
    Ok((machine, session, sftp))
}

async fn refuse_if_larger(sftp: &Sftp, path: &str, limit: u64) -> Result<(), AppError> {
    let size = sftp.size(path).await.map_err(AppError::other)?;
    if size > limit {
        return Err(AppError::other(format!(
            "{path} is {size} bytes; the limit here is {limit} bytes"
        )));
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct Listing {
    path: String,
    entries: Vec<RemoteEntry>,
}

#[tauri::command]
pub async fn sftp_list(
    state: State<'_, AppState>,
    id: String,
    path: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<Listing, AppError> {
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    let path = sftp.canonicalize(&path).await.map_err(AppError::other)?;
    let entries = sftp.list(&path).await.map_err(AppError::other)?;
    Ok(Listing { path, entries })
}

#[tauri::command]
pub async fn sftp_mkdir(
    state: State<'_, AppState>,
    id: String,
    path: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<(), AppError> {
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    sftp.create_dir(&path).await.map_err(AppError::other)
}

/// Rename, or move when `to` is in another folder.
#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    id: String,
    from: String,
    to: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<(), AppError> {
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    if sftp.exists(&to).await.map_err(AppError::other)? {
        return Err(AppError::other(format!("{to} already exists")));
    }
    sftp.rename(&from, &to).await.map_err(AppError::other)
}

#[tauri::command]
pub async fn sftp_remove(
    state: State<'_, AppState>,
    id: String,
    path: String,
    is_dir: bool,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<(), AppError> {
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    let removed = if is_dir {
        sftp.remove_dir(&path).await
    } else {
        sftp.remove_file(&path).await
    };
    removed.map_err(AppError::other)
}

#[tauri::command]
pub async fn sftp_download(
    state: State<'_, AppState>,
    id: String,
    remote: String,
    local: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<u64, AppError> {
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    let mut output = tokio::fs::File::create(&local)
        .await
        .map_err(AppError::other)?;
    sftp.download(&remote, &mut output)
        .await
        .map_err(AppError::other)
}

#[tauri::command]
pub async fn sftp_upload(
    state: State<'_, AppState>,
    id: String,
    local: String,
    remote: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<u64, AppError> {
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    let mut input = tokio::fs::File::open(&local)
        .await
        .map_err(AppError::other)?;
    sftp.upload(&mut input, &remote)
        .await
        .map_err(AppError::other)
}

#[derive(serde::Serialize)]
pub struct TextFile {
    content: String,
    size: u64,
}

#[tauri::command]
pub async fn sftp_read_text(
    state: State<'_, AppState>,
    id: String,
    path: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<TextFile, AppError> {
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    refuse_if_larger(&sftp, &path, MAX_TEXT_BYTES).await?;
    let bytes = sftp.read(&path).await.map_err(AppError::other)?;
    let size = bytes.len() as u64;
    let content = String::from_utf8(bytes)
        .map_err(|_| AppError::other(format!("{path} is not UTF-8 text")))?;
    Ok(TextFile { content, size })
}

#[tauri::command]
pub async fn sftp_write_text(
    state: State<'_, AppState>,
    id: String,
    path: String,
    content: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<(), AppError> {
    if content.len() as u64 > MAX_TEXT_BYTES {
        return Err(AppError::other("the text is larger than 2 MiB"));
    }
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    sftp.write(&path, content.as_bytes())
        .await
        .map_err(AppError::other)
}

#[tauri::command]
pub async fn sftp_read_base64(
    state: State<'_, AppState>,
    id: String,
    path: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<String, AppError> {
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    refuse_if_larger(&sftp, &path, MAX_INLINE_BYTES).await?;
    let bytes = sftp.read(&path).await.map_err(AppError::other)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
pub async fn sftp_write_base64(
    state: State<'_, AppState>,
    id: String,
    path: String,
    data: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<u64, AppError> {
    // Base64 is 4/3 of the size, so this bounds the decoded size before decoding.
    if data.len() as u64 > MAX_INLINE_BYTES / 3 * 4 + 4 {
        return Err(AppError::other("the file is larger than 64 MiB"));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.trim())
        .map_err(|_| AppError::other("the upload was not valid base64"))?;
    let (_, _session, sftp) = open_sftp(&state, &id, &credentials, trust.as_deref()).await?;
    sftp.write(&path, &bytes).await.map_err(AppError::other)?;
    Ok(bytes.len() as u64)
}
