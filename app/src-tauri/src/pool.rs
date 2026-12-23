//! One SSH connection per machine, shared by its terminals, file actions,
//! metrics, and forwards. A connection that died is replaced on next use, so
//! a dropped network reconnects without the person doing anything.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use termix_core::{Machine, MachineId};
use termix_session::Workspace;
use termix_ssh::SshSession;

use crate::session::{connect, AppError, Credentials};

#[derive(Default)]
pub struct Pool {
    open: Mutex<HashMap<MachineId, Arc<SshSession>>>,
}

impl Pool {
    /// The live connection for this machine, connecting first if there is none.
    /// Credentials and `trust` are only used when a new connection is needed.
    pub async fn get(
        &self,
        workspace: &Workspace,
        machine: &Machine,
        credentials: &Credentials,
        trust: Option<&str>,
    ) -> Result<Arc<SshSession>, AppError> {
        if let Some(session) = self.live(machine.id) {
            return Ok(session);
        }
        // The lock is not held while connecting, so one slow machine does not
        // hold up the others. If two callers race, the later connection wins.
        let session = Arc::new(connect(workspace, machine, credentials, trust).await?);
        tracing::info!(machine = %machine.name, "connected");
        let replaced = self
            .open
            .lock()
            .expect("pool lock")
            .insert(machine.id, session.clone());
        if let Some(old) = replaced {
            tokio::spawn(async move {
                let _ = old.disconnect().await;
            });
        }
        Ok(session)
    }

    fn live(&self, id: MachineId) -> Option<Arc<SshSession>> {
        let mut open = self.open.lock().expect("pool lock");
        match open.get(&id) {
            Some(session) if !session.is_closed() => Some(session.clone()),
            Some(_) => {
                tracing::info!(%id, "pooled connection ended; reconnecting on next use");
                open.remove(&id);
                None
            }
            None => None,
        }
    }

    pub fn is_connected(&self, id: MachineId) -> bool {
        self.live(id).is_some()
    }

    /// Close the connection. Terminals and forwards on it end with it.
    pub async fn close(&self, id: MachineId) {
        let session = self.open.lock().expect("pool lock").remove(&id);
        if let Some(session) = session {
            let _ = session.disconnect().await;
        }
    }
}
