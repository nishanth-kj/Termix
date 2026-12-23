//! Local SQLite database. Secrets are stored only as ciphertext.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use termix_core::{Machine, MachineId, NewMachine, Protocol};
use termix_security::Vault;
use uuid::Uuid;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS machines (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    username TEXT NOT NULL,
    protocol TEXT NOT NULL,
    os_hint TEXT,
    favorite INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    group_name TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_connected_at TEXT
);
CREATE TABLE IF NOT EXISTS machine_tags (
    machine_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (machine_id, tag)
);
CREATE TABLE IF NOT EXISTS known_hosts (
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    algorithm TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    trusted_at TEXT NOT NULL,
    PRIMARY KEY (host, port)
);
CREATE TABLE IF NOT EXISTS secrets (
    id TEXT PRIMARY KEY,
    machine_id TEXT,
    kind TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS command_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    body TEXT NOT NULL,
    destructive INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    machine_id TEXT,
    action TEXT NOT NULL,
    detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#;

/// Changes after the first schema, applied in order exactly once.
const MIGRATIONS: &[(i64, &str)] = &[(
    2,
    r#"
ALTER TABLE machines ADD COLUMN persistent_shell INTEGER NOT NULL DEFAULT 0;
-- Deleted machines are remembered so a sync does not bring them back.
CREATE TABLE IF NOT EXISTS deleted_machines (
    id TEXT PRIMARY KEY,
    deleted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS forwards (
    id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL,
    bind_port INTEGER NOT NULL,
    target_host TEXT NOT NULL,
    target_port INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
"#,
)];

const MACHINE_COLUMNS: &str = "id, name, host, port, username, protocol, os_hint, favorite, notes, group_name, created_at, updated_at, last_connected_at, persistent_shell";

fn migrate(conn: &mut Connection) -> Result<(), StoreError> {
    conn.execute_batch(SCHEMA)?;
    conn.execute(
        "INSERT OR IGNORE INTO schema_migrations (version) VALUES (1)",
        [],
    )?;
    for (version, sql) in MIGRATIONS {
        let applied: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
            params![version],
            |row| row.get(0),
        )?;
        if applied {
            continue;
        }
        // A failed migration leaves the database as it was.
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.execute(
            "INSERT INTO schema_migrations (version) VALUES (?1)",
            params![version],
        )?;
        tx.commit()?;
    }
    Ok(())
}

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Core(#[from] termix_core::CoreError),
    #[error(transparent)]
    Crypto(#[from] termix_security::CryptoError),
    #[error("machine {0} was not found")]
    NotFound(Uuid),
    #[error("no machine named {0}")]
    UnknownName(String),
    #[error("multiple machines named {0}; use the id")]
    AmbiguousName(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Invalid(&'static str),
}

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        migrate(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn open_in_memory() -> Result<Self, StoreError> {
        let mut conn = Connection::open_in_memory()?;
        migrate(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn insert_machine(&self, machine: NewMachine) -> Result<Machine, StoreError> {
        machine.validate()?;
        let now = Utc::now();
        let id = Uuid::new_v4();
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT INTO machines (id, name, host, port, username, protocol, os_hint, favorite, notes, group_name, created_at, updated_at, persistent_shell)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?10, ?10, ?11)",
            params![
                id.to_string(),
                machine.name.trim(),
                machine.host.trim(),
                machine.port,
                machine.username.trim(),
                machine.protocol.as_str(),
                machine.os_hint,
                machine.notes,
                clean_group(machine.group.as_deref()),
                now.to_rfc3339(),
                machine.persistent_shell,
            ],
        )?;
        replace_tags(&conn, id, &machine.tags)?;
        drop(conn);
        self.machine(id)?.ok_or(StoreError::NotFound(id))
    }

    /// Change a saved machine. Its id, pinned host key, and saved secrets stay.
    pub fn update_machine(
        &self,
        id: MachineId,
        machine: NewMachine,
    ) -> Result<Machine, StoreError> {
        machine.validate()?;
        let conn = self.conn.lock().expect("database lock");
        let changed = conn.execute(
            "UPDATE machines SET name = ?1, host = ?2, port = ?3, username = ?4, protocol = ?5,
                os_hint = ?6, notes = ?7, group_name = ?8, persistent_shell = ?9, updated_at = ?10
             WHERE id = ?11",
            params![
                machine.name.trim(),
                machine.host.trim(),
                machine.port,
                machine.username.trim(),
                machine.protocol.as_str(),
                machine.os_hint,
                machine.notes,
                clean_group(machine.group.as_deref()),
                machine.persistent_shell,
                Utc::now().to_rfc3339(),
                id.to_string(),
            ],
        )?;
        if changed == 0 {
            return Err(StoreError::NotFound(id));
        }
        replace_tags(&conn, id, &machine.tags)?;
        drop(conn);
        self.machine(id)?.ok_or(StoreError::NotFound(id))
    }

    /// Write a machine exactly as another device described it, keeping its id
    /// and timestamps. Used by sync, which decides beforehand which copy wins.
    pub fn put_synced_machine(&self, machine: &Machine) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT INTO machines (id, name, host, port, username, protocol, os_hint, favorite, notes, group_name, created_at, updated_at, last_connected_at, persistent_shell)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, host = excluded.host, port = excluded.port,
                username = excluded.username, protocol = excluded.protocol, os_hint = excluded.os_hint,
                favorite = excluded.favorite, notes = excluded.notes, group_name = excluded.group_name,
                updated_at = excluded.updated_at, persistent_shell = excluded.persistent_shell,
                last_connected_at = COALESCE(machines.last_connected_at, excluded.last_connected_at)",
            params![
                machine.id.to_string(),
                machine.name,
                machine.host,
                machine.port,
                machine.username,
                machine.protocol.as_str(),
                machine.os_hint,
                machine.favorite,
                machine.notes,
                machine.group,
                machine.created_at.to_rfc3339(),
                machine.updated_at.to_rfc3339(),
                machine.last_connected_at.map(|at| at.to_rfc3339()),
                machine.persistent_shell,
            ],
        )?;
        replace_tags(&conn, machine.id, &machine.tags)?;
        conn.execute(
            "DELETE FROM deleted_machines WHERE id = ?1",
            params![machine.id.to_string()],
        )?;
        Ok(())
    }

    /// Machines deleted on this device, with when, so sync can delete them elsewhere.
    pub fn deleted_machines(&self) -> Result<Vec<(MachineId, DateTime<Utc>)>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare("SELECT id, deleted_at FROM deleted_machines")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, at) = row?;
            if let Ok(id) = Uuid::parse_str(&id) {
                out.push((id, parse_time(&at)));
            }
        }
        Ok(out)
    }

    /// Record a deletion that happened on another device, and apply it here.
    pub fn apply_synced_deletion(
        &self,
        id: MachineId,
        deleted_at: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        // NotFound only means this device never had it.
        match self.delete_machine_at(id, deleted_at) {
            Ok(()) | Err(StoreError::NotFound(_)) => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub fn known_hosts(&self) -> Result<Vec<KnownHost>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare(
            "SELECT host, port, algorithm, fingerprint FROM known_hosts ORDER BY host, port",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(KnownHost {
                host: row.get(0)?,
                port: row.get(1)?,
                algorithm: row.get(2)?,
                fingerprint: row.get(3)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        Ok(conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: Option<&str>) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        match value {
            Some(value) => conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?,
            None => conn.execute("DELETE FROM settings WHERE key = ?1", params![key])?,
        };
        Ok(())
    }

    pub fn add_forward(
        &self,
        machine_id: MachineId,
        forward: &NewForward,
    ) -> Result<SavedForward, StoreError> {
        forward.validate()?;
        let id = Uuid::new_v4();
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT INTO forwards (id, machine_id, bind_port, target_host, target_port, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id.to_string(),
                machine_id.to_string(),
                forward.bind_port,
                forward.target_host.trim(),
                forward.target_port,
                Utc::now().to_rfc3339(),
            ],
        )?;
        Ok(SavedForward {
            id,
            machine_id,
            bind_port: forward.bind_port,
            target_host: forward.target_host.trim().to_string(),
            target_port: forward.target_port,
        })
    }

    pub fn forwards(&self, machine_id: MachineId) -> Result<Vec<SavedForward>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare(
            "SELECT id, machine_id, bind_port, target_host, target_port FROM forwards
             WHERE machine_id = ?1 ORDER BY created_at",
        )?;
        let rows = stmt.query_map(params![machine_id.to_string()], map_forward)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn all_forwards(&self) -> Result<Vec<SavedForward>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare(
            "SELECT id, machine_id, bind_port, target_host, target_port FROM forwards ORDER BY created_at",
        )?;
        let rows = stmt.query_map([], map_forward)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    /// Keep a forward definition from another device. Its id makes this idempotent.
    pub fn put_synced_forward(&self, forward: &SavedForward) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT OR IGNORE INTO forwards (id, machine_id, bind_port, target_host, target_port, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                forward.id.to_string(),
                forward.machine_id.to_string(),
                forward.bind_port,
                forward.target_host,
                forward.target_port,
                Utc::now().to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn remove_forward(&self, id: Uuid) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "DELETE FROM forwards WHERE id = ?1",
            params![id.to_string()],
        )?;
        Ok(())
    }

    pub fn list_machines(&self) -> Result<Vec<Machine>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare(&format!(
            "SELECT {MACHINE_COLUMNS} FROM machines ORDER BY favorite DESC, name COLLATE NOCASE"
        ))?;
        let rows = stmt.query_map([], map_machine)?;
        let mut machines = Vec::new();
        for row in rows {
            let mut machine = row?;
            machine.tags = tags_for(&conn, machine.id)?;
            machines.push(machine);
        }
        Ok(machines)
    }

    pub fn machine(&self, id: MachineId) -> Result<Option<Machine>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare(&format!(
            "SELECT {MACHINE_COLUMNS} FROM machines WHERE id = ?1"
        ))?;
        let mut rows = stmt.query(params![id.to_string()])?;
        if let Some(row) = rows.next()? {
            let mut machine = map_machine(row)?;
            machine.tags = tags_for(&conn, machine.id)?;
            Ok(Some(machine))
        } else {
            Ok(None)
        }
    }

    /// Accept a UUID or a unique saved name. Names are matched case-insensitively.
    pub fn resolve(&self, id_or_name: &str) -> Result<Machine, StoreError> {
        let key = id_or_name.trim();
        if key.is_empty() {
            return Err(StoreError::UnknownName(key.to_string()));
        }
        if let Ok(id) = Uuid::parse_str(key) {
            return self.machine(id)?.ok_or(StoreError::NotFound(id));
        }
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare(&format!(
            "SELECT {MACHINE_COLUMNS} FROM machines WHERE name = ?1 COLLATE NOCASE"
        ))?;
        let rows = stmt.query_map(params![key], map_machine)?;
        let mut matches = Vec::new();
        for row in rows {
            let mut machine = row?;
            machine.tags = tags_for(&conn, machine.id)?;
            matches.push(machine);
        }
        match matches.len() {
            0 => Err(StoreError::UnknownName(key.to_string())),
            1 => Ok(matches.remove(0)),
            _ => Err(StoreError::AmbiguousName(key.to_string())),
        }
    }

    pub fn set_favorite(&self, id: MachineId, favorite: bool) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let n = conn.execute(
            "UPDATE machines SET favorite = ?1, updated_at = ?2 WHERE id = ?3",
            params![favorite as i64, Utc::now().to_rfc3339(), id.to_string()],
        )?;
        if n == 0 {
            return Err(StoreError::NotFound(id));
        }
        Ok(())
    }

    pub fn delete_machine(&self, id: MachineId) -> Result<(), StoreError> {
        self.delete_machine_at(id, Utc::now())
    }

    fn delete_machine_at(&self, id: MachineId, at: DateTime<Utc>) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT INTO deleted_machines (id, deleted_at) VALUES (?1, ?2)
             ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)",
            params![id.to_string(), at.to_rfc3339()],
        )?;
        conn.execute(
            "DELETE FROM forwards WHERE machine_id = ?1",
            params![id.to_string()],
        )?;
        conn.execute(
            "DELETE FROM machine_tags WHERE machine_id = ?1",
            params![id.to_string()],
        )?;
        conn.execute(
            "DELETE FROM secrets WHERE machine_id = ?1",
            params![id.to_string()],
        )?;
        let n = conn.execute(
            "DELETE FROM machines WHERE id = ?1",
            params![id.to_string()],
        )?;
        if n == 0 {
            return Err(StoreError::NotFound(id));
        }
        Ok(())
    }

    pub fn mark_connected(&self, id: MachineId) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE machines SET last_connected_at = ?1, updated_at = ?1 WHERE id = ?2",
            params![now, id.to_string()],
        )?;
        Ok(())
    }

    pub fn trust_host(
        &self,
        host: &str,
        port: u16,
        algorithm: &str,
        fingerprint: &str,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT INTO known_hosts (host, port, algorithm, fingerprint, trusted_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(host, port) DO UPDATE SET algorithm = excluded.algorithm, fingerprint = excluded.fingerprint, trusted_at = excluded.trusted_at",
            params![host, port, algorithm, fingerprint, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn trusted_fingerprint(&self, host: &str, port: u16) -> Result<Option<String>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt =
            conn.prepare("SELECT fingerprint FROM known_hosts WHERE host = ?1 AND port = ?2")?;
        let mut rows = stmt.query(params![host, port])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    pub fn put_secret(
        &self,
        vault: &Vault,
        machine_id: Option<MachineId>,
        kind: &str,
        plaintext: &[u8],
    ) -> Result<Uuid, StoreError> {
        let ciphertext = vault.encrypt(plaintext)?;
        let id = Uuid::new_v4();
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT INTO secrets (id, machine_id, kind, ciphertext, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id.to_string(),
                machine_id.map(|id| id.to_string()),
                kind,
                ciphertext,
                Utc::now().to_rfc3339(),
            ],
        )?;
        Ok(id)
    }

    pub fn read_secret(&self, vault: &Vault, id: Uuid) -> Result<Vec<u8>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let ciphertext: String = conn.query_row(
            "SELECT ciphertext FROM secrets WHERE id = ?1",
            params![id.to_string()],
            |row| row.get(0),
        )?;
        Ok(vault.decrypt(&ciphertext)?)
    }

    /// Replace the saved secret of this kind for a machine.
    pub fn set_machine_secret(
        &self,
        vault: &Vault,
        machine_id: MachineId,
        kind: &str,
        plaintext: &[u8],
    ) -> Result<(), StoreError> {
        self.clear_machine_secret(machine_id, kind)?;
        self.put_secret(vault, Some(machine_id), kind, plaintext)?;
        Ok(())
    }

    pub fn machine_secret(
        &self,
        vault: &Vault,
        machine_id: MachineId,
        kind: &str,
    ) -> Result<Option<Vec<u8>>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let ciphertext = conn
            .query_row(
                "SELECT ciphertext FROM secrets WHERE machine_id = ?1 AND kind = ?2",
                params![machine_id.to_string(), kind],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        ciphertext
            .map(|blob| vault.decrypt(&blob).map_err(StoreError::from))
            .transpose()
    }

    pub fn clear_machine_secret(
        &self,
        machine_id: MachineId,
        kind: &str,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "DELETE FROM secrets WHERE machine_id = ?1 AND kind = ?2",
            params![machine_id.to_string(), kind],
        )?;
        Ok(())
    }

    /// Forget a pinned host key. The next connection is treated as a new host.
    pub fn forget_host(&self, host: &str, port: u16) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let removed = conn.execute(
            "DELETE FROM known_hosts WHERE host = ?1 AND port = ?2",
            params![host, port],
        )?;
        Ok(removed > 0)
    }

    pub fn insert_template(
        &self,
        name: &str,
        body: &str,
        destructive: bool,
    ) -> Result<Uuid, StoreError> {
        let id = Uuid::new_v4();
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT INTO command_templates (id, name, body, destructive, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id.to_string(), name, body, destructive as i64, Utc::now().to_rfc3339()],
        )?;
        Ok(id)
    }

    pub fn list_templates(&self) -> Result<Vec<Template>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare(
            "SELECT id, name, body, destructive FROM command_templates ORDER BY name COLLATE NOCASE",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Template {
                id: Uuid::parse_str(&row.get::<_, String>(0)?).unwrap_or_else(|_| Uuid::nil()),
                name: row.get(1)?,
                body: row.get(2)?,
                destructive: row.get::<_, i64>(3)? != 0,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn log(
        &self,
        machine_id: Option<MachineId>,
        action: &str,
        detail: &str,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("database lock");
        conn.execute(
            "INSERT INTO activity_log (at, machine_id, action, detail) VALUES (?1, ?2, ?3, ?4)",
            params![
                Utc::now().to_rfc3339(),
                machine_id.map(|id| id.to_string()),
                action,
                detail,
            ],
        )?;
        Ok(())
    }

    pub fn recent_activity(&self, limit: usize) -> Result<Vec<Activity>, StoreError> {
        let conn = self.conn.lock().expect("database lock");
        let mut stmt = conn.prepare(
            "SELECT at, machine_id, action, detail FROM activity_log ORDER BY id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            let machine: Option<String> = row.get(1)?;
            Ok(Activity {
                at: row.get(0)?,
                machine_id: machine.and_then(|s| Uuid::parse_str(&s).ok()),
                action: row.get(2)?,
                detail: row.get(3)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct KnownHost {
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
}

/// A port forward to start on demand: `127.0.0.1:bind_port` here reaches
/// `target_host:target_port` as seen from the machine. `bind_port` 0 picks a free port.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct NewForward {
    pub bind_port: u16,
    pub target_host: String,
    pub target_port: u16,
}

impl NewForward {
    fn validate(&self) -> Result<(), StoreError> {
        if self.target_host.trim().is_empty() {
            return Err(StoreError::Invalid("the target host is empty"));
        }
        if self.target_port == 0 {
            return Err(StoreError::Invalid("the target port must be 1-65535"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct SavedForward {
    pub id: Uuid,
    pub machine_id: MachineId,
    pub bind_port: u16,
    pub target_host: String,
    pub target_port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Template {
    pub id: Uuid,
    pub name: String,
    pub body: String,
    pub destructive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Activity {
    pub at: String,
    pub machine_id: Option<MachineId>,
    pub action: String,
    pub detail: String,
}

fn map_forward(row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedForward> {
    Ok(SavedForward {
        id: Uuid::parse_str(&row.get::<_, String>(0)?).unwrap_or_else(|_| Uuid::nil()),
        machine_id: Uuid::parse_str(&row.get::<_, String>(1)?).unwrap_or_else(|_| Uuid::nil()),
        bind_port: row.get(2)?,
        target_host: row.get(3)?,
        target_port: row.get(4)?,
    })
}

/// An empty group name means no group.
fn clean_group(group: Option<&str>) -> Option<&str> {
    group.map(str::trim).filter(|group| !group.is_empty())
}

fn replace_tags(conn: &Connection, id: MachineId, tags: &[String]) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM machine_tags WHERE machine_id = ?1",
        params![id.to_string()],
    )?;
    for tag in tags
        .iter()
        .map(|tag| tag.trim())
        .filter(|tag| !tag.is_empty())
    {
        conn.execute(
            "INSERT OR IGNORE INTO machine_tags (machine_id, tag) VALUES (?1, ?2)",
            params![id.to_string(), tag],
        )?;
    }
    Ok(())
}

fn tags_for(conn: &Connection, id: MachineId) -> rusqlite::Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT tag FROM machine_tags WHERE machine_id = ?1 ORDER BY tag")?;
    let rows = stmt.query_map(params![id.to_string()], |row| row.get(0))?;
    rows.collect()
}

fn map_machine(row: &rusqlite::Row<'_>) -> rusqlite::Result<Machine> {
    let protocol = Protocol::parse(&row.get::<_, String>(5)?).unwrap_or(Protocol::Ssh);
    Ok(Machine {
        id: Uuid::parse_str(&row.get::<_, String>(0)?).unwrap_or_else(|_| Uuid::nil()),
        name: row.get(1)?,
        host: row.get(2)?,
        port: row.get(3)?,
        username: row.get(4)?,
        protocol,
        os_hint: row.get(6)?,
        favorite: row.get::<_, i64>(7)? != 0,
        notes: row.get(8)?,
        group: row.get(9)?,
        created_at: parse_time(&row.get::<_, String>(10)?),
        updated_at: parse_time(&row.get::<_, String>(11)?),
        last_connected_at: row.get::<_, Option<String>>(12)?.map(|s| parse_time(&s)),
        persistent_shell: row.get::<_, i64>(13)? != 0,
        tags: Vec::new(),
    })
}

fn parse_time(value: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(value)
        .map(|t| t.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

pub fn default_db_path() -> PathBuf {
    data_dir().join("termix.sqlite")
}

pub fn default_key_path() -> PathBuf {
    data_dir().join("master.key")
}

/// `TERMIX_DATA_DIR` overrides the location, for tests and portable setups.
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("TERMIX_DATA_DIR").filter(|dir| !dir.is_empty()) {
        return PathBuf::from(dir);
    }
    directories::ProjectDirs::from("com", "Termix", "Termix")
        .map(|dirs| dirs.data_local_dir().to_path_buf())
        .unwrap_or_else(|| PathBuf::from(".termix"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use termix_core::NewMachine;

    fn sample() -> NewMachine {
        NewMachine {
            name: "edge".into(),
            host: "10.0.0.8".into(),
            port: 22,
            username: "ops".into(),
            protocol: Protocol::Ssh,
            os_hint: Some("linux".into()),
            notes: String::new(),
            tags: vec!["prod".into(), "edge".into()],
            group: Some("production".into()),
            persistent_shell: false,
        }
    }

    #[test]
    fn machines_round_trip() {
        let db = Database::open_in_memory().unwrap();
        let created = db.insert_machine(sample()).unwrap();
        assert_eq!(created.tags, vec!["edge".to_string(), "prod".to_string()]);
        db.set_favorite(created.id, true).unwrap();
        let listed = db.list_machines().unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].favorite);
        db.trust_host("10.0.0.8", 22, "ssh-ed25519", "SHA256:abc")
            .unwrap();
        assert_eq!(
            db.trusted_fingerprint("10.0.0.8", 22).unwrap().as_deref(),
            Some("SHA256:abc")
        );
        assert_eq!(db.resolve("EDGE").unwrap().id, created.id);
        assert_eq!(db.resolve(&created.id.to_string()).unwrap().id, created.id);
    }

    #[test]
    fn resolve_rejects_unknown_and_duplicate_names() {
        let db = Database::open_in_memory().unwrap();
        db.insert_machine(sample()).unwrap();
        let mut twin = sample();
        twin.host = "10.0.0.9".into();
        db.insert_machine(twin).unwrap();
        assert!(matches!(
            db.resolve("missing"),
            Err(StoreError::UnknownName(_))
        ));
        assert!(matches!(
            db.resolve("edge"),
            Err(StoreError::AmbiguousName(_))
        ));
    }

    #[test]
    fn machine_secret_is_replaced_and_deleted_with_the_machine() {
        let db = Database::open_in_memory().unwrap();
        let vault = Vault::generate();
        let machine = db.insert_machine(sample()).unwrap();
        assert_eq!(
            db.machine_secret(&vault, machine.id, "password").unwrap(),
            None
        );
        db.set_machine_secret(&vault, machine.id, "password", b"one")
            .unwrap();
        db.set_machine_secret(&vault, machine.id, "password", b"two")
            .unwrap();
        assert_eq!(
            db.machine_secret(&vault, machine.id, "password").unwrap(),
            Some(b"two".to_vec())
        );
        db.delete_machine(machine.id).unwrap();
        assert_eq!(
            db.machine_secret(&vault, machine.id, "password").unwrap(),
            None
        );
    }

    #[test]
    fn updating_keeps_the_id_and_replaces_tags() {
        let db = Database::open_in_memory().unwrap();
        let created = db.insert_machine(sample()).unwrap();
        let mut changed = sample();
        changed.name = "edge-2".into();
        changed.tags = vec!["staging".into()];
        changed.group = Some("  ".into());
        changed.persistent_shell = true;
        let updated = db.update_machine(created.id, changed).unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.name, "edge-2");
        assert_eq!(updated.tags, vec!["staging".to_string()]);
        assert_eq!(updated.group, None);
        assert!(updated.persistent_shell);
        assert!(matches!(
            db.update_machine(Uuid::new_v4(), sample()),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn deleting_leaves_a_tombstone_that_a_synced_copy_clears() {
        let db = Database::open_in_memory().unwrap();
        let machine = db.insert_machine(sample()).unwrap();
        db.add_forward(
            machine.id,
            &NewForward {
                bind_port: 0,
                target_host: "127.0.0.1".into(),
                target_port: 5432,
            },
        )
        .unwrap();
        db.delete_machine(machine.id).unwrap();
        assert_eq!(db.deleted_machines().unwrap()[0].0, machine.id);
        assert!(db.all_forwards().unwrap().is_empty());
        db.put_synced_machine(&machine).unwrap();
        assert!(db.deleted_machines().unwrap().is_empty());
        assert_eq!(db.list_machines().unwrap()[0].id, machine.id);
        db.apply_synced_deletion(Uuid::new_v4(), Utc::now())
            .unwrap();
    }

    #[test]
    fn migrations_upgrade_a_version_one_database() {
        let path = std::env::temp_dir().join(format!("termix-migrate-{}.sqlite", Uuid::new_v4()));
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(SCHEMA).unwrap();
            conn.execute("INSERT INTO schema_migrations (version) VALUES (1)", [])
                .unwrap();
            conn.execute(
                "INSERT INTO machines (id, name, host, port, username, protocol, favorite, notes, created_at, updated_at)
                 VALUES (?1, 'old', 'h', 22, 'u', 'ssh', 0, '', ?2, ?2)",
                params![Uuid::new_v4().to_string(), Utc::now().to_rfc3339()],
            )
            .unwrap();
        }
        let db = Database::open(&path).unwrap();
        let machines = db.list_machines().unwrap();
        assert_eq!(machines.len(), 1);
        assert!(!machines[0].persistent_shell);
        drop(db);
        // Opening again must not re-run the migration.
        Database::open(&path).unwrap();
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn settings_round_trip() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.setting("theme").unwrap(), None);
        db.set_setting("theme", Some("light")).unwrap();
        assert_eq!(db.setting("theme").unwrap().as_deref(), Some("light"));
        db.set_setting("theme", None).unwrap();
        assert_eq!(db.setting("theme").unwrap(), None);
    }

    #[test]
    fn forgetting_a_host_removes_the_pin() {
        let db = Database::open_in_memory().unwrap();
        db.trust_host("h", 22, "ssh-ed25519", "SHA256:abc").unwrap();
        assert!(db.forget_host("h", 22).unwrap());
        assert!(!db.forget_host("h", 22).unwrap());
        assert_eq!(db.trusted_fingerprint("h", 22).unwrap(), None);
    }

    #[test]
    fn secrets_are_not_plaintext() {
        let db = Database::open_in_memory().unwrap();
        let vault = Vault::generate();
        let id = db.put_secret(&vault, None, "password", b"hunter2").unwrap();
        let conn = db.conn.lock().unwrap();
        let stored: String = conn
            .query_row(
                "SELECT ciphertext FROM secrets WHERE id = ?1",
                params![id.to_string()],
                |r| r.get(0),
            )
            .unwrap();
        drop(conn);
        assert!(!stored.contains("hunter2"));
        assert_eq!(db.read_secret(&vault, id).unwrap(), b"hunter2");
    }
}
