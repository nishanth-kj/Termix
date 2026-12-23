//! Saved local port forwards and the ones running now.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::State;
use termix_ssh::forward::{forward_local, ForwardSpec, LocalForward};
use termix_storage::{NewForward, SavedForward};
use uuid::Uuid;

use crate::session::{AppError, Credentials};
use crate::{load, AppState};

#[derive(Default)]
pub struct Forwards {
    running: Mutex<HashMap<Uuid, LocalForward>>,
}

impl Forwards {
    /// Stop one forward. Dropping it closes the listener and its connections.
    fn stop(&self, id: Uuid) {
        self.running.lock().expect("forwards lock").remove(&id);
    }

    pub fn stop_machine(&self, machine_forwards: &[SavedForward]) {
        let mut running = self.running.lock().expect("forwards lock");
        for forward in machine_forwards {
            running.remove(&forward.id);
        }
    }

    fn row(&self, saved: SavedForward) -> ForwardRow {
        let mut running = self.running.lock().expect("forwards lock");
        // A forward whose SSH connection ended is no longer running.
        if running
            .get(&saved.id)
            .is_some_and(|live| !live.is_running())
        {
            running.remove(&saved.id);
        }
        let live = running.get(&saved.id);
        ForwardRow {
            running: live.is_some(),
            local_port: live.map(|live| live.local_addr.port()),
            connections: live.map_or(0, LocalForward::connections),
            saved,
        }
    }
}

#[derive(serde::Serialize)]
pub struct ForwardRow {
    #[serde(flatten)]
    saved: SavedForward,
    running: bool,
    local_port: Option<u16>,
    connections: u64,
}

fn parse_id(id: &str) -> Result<Uuid, AppError> {
    Uuid::parse_str(id).map_err(|_| AppError::other("unknown forward"))
}

fn saved(state: &AppState, id: Uuid) -> Result<SavedForward, AppError> {
    state
        .workspace
        .db
        .all_forwards()
        .map_err(AppError::other)?
        .into_iter()
        .find(|forward| forward.id == id)
        .ok_or_else(|| AppError::other("this forward was removed"))
}

#[tauri::command]
pub fn list_forwards(state: State<'_, AppState>, id: String) -> Result<Vec<ForwardRow>, AppError> {
    let machine = load(&state, &id)?;
    let saved = state
        .workspace
        .db
        .forwards(machine.id)
        .map_err(AppError::other)?;
    Ok(saved
        .into_iter()
        .map(|forward| state.forwards.row(forward))
        .collect())
}

#[tauri::command]
pub fn add_forward(
    state: State<'_, AppState>,
    id: String,
    bind_port: u16,
    target_host: String,
    target_port: u16,
) -> Result<ForwardRow, AppError> {
    let machine = load(&state, &id)?;
    let saved = state
        .workspace
        .db
        .add_forward(
            machine.id,
            &NewForward {
                bind_port,
                target_host,
                target_port,
            },
        )
        .map_err(AppError::other)?;
    Ok(state.forwards.row(saved))
}

#[tauri::command]
pub fn remove_forward(state: State<'_, AppState>, forward_id: String) -> Result<(), AppError> {
    let id = parse_id(&forward_id)?;
    state.forwards.stop(id);
    state
        .workspace
        .db
        .remove_forward(id)
        .map_err(AppError::other)
}

#[tauri::command]
pub async fn start_forward(
    state: State<'_, AppState>,
    forward_id: String,
    credentials: Credentials,
    trust: Option<String>,
) -> Result<ForwardRow, AppError> {
    let id = parse_id(&forward_id)?;
    let saved = saved(&state, id)?;
    let machine = load(&state, &saved.machine_id.to_string())?;
    let session = state
        .pool
        .get(&state.workspace, &machine, &credentials, trust.as_deref())
        .await?;
    let spec = ForwardSpec {
        bind_address: "127.0.0.1".into(),
        bind_port: saved.bind_port,
        target_host: saved.target_host.clone(),
        target_port: saved.target_port,
    };
    let live = forward_local(session, spec)
        .await
        .map_err(AppError::other)?;
    tracing::info!(machine = %machine.name, local = %live.local_addr, "forward started");
    state
        .forwards
        .running
        .lock()
        .expect("forwards lock")
        .insert(id, live);
    Ok(state.forwards.row(saved))
}

#[tauri::command]
pub fn stop_forward(state: State<'_, AppState>, forward_id: String) -> Result<(), AppError> {
    state.forwards.stop(parse_id(&forward_id)?);
    Ok(())
}
