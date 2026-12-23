//! Keep machines in step across devices without a Termix server.
//!
//! A device writes a [`Snapshot`] of its machines, deletions, pinned host keys,
//! saved forwards, and optionally saved secrets. It is sealed with a passphrase
//! (Argon2id, then AES-256-GCM) and stored as one file on a machine the person
//! already uses, over SFTP. Every device that knows the passphrase pulls the
//! file, merges it, and pushes the result. The machine holding the file only
//! ever sees ciphertext.
//!
//! Merge rules, per machine id: the newer `updated_at` wins, and a deletion
//! wins over any edit older than it. Pinned host keys are added but never
//! replaced: a different fingerprint for the same host is reported, because
//! silently accepting it would defeat host-key pinning.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use termix_core::{Machine, MachineId};
use termix_sftp::Sftp;
use termix_storage::{KnownHost, SavedForward};

use crate::{SessionError, Workspace, KEY_SECRET, PASSWORD_SECRET};

/// First line of an exported bundle, so a pasted file is recognised.
pub const ARMOR: &str = "TERMIX-SYNC-1";
const FORMAT: u32 = 1;
/// Where the bundle lives on the sync host, relative to the SFTP home folder.
pub const DEFAULT_REMOTE_PATH: &str = ".termix/sync.bundle";
const SECRET_KINDS: [&str; 2] = [PASSWORD_SECRET, KEY_SECRET];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub format: u32,
    pub exported_at: DateTime<Utc>,
    pub machines: Vec<Machine>,
    pub deleted: Vec<Tombstone>,
    pub known_hosts: Vec<KnownHost>,
    pub forwards: Vec<SavedForward>,
    #[serde(default)]
    pub secrets: Vec<SyncedSecret>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tombstone {
    pub id: MachineId,
    pub deleted_at: DateTime<Utc>,
}

/// A saved password or key, carried in plaintext inside the sealed bundle only.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncedSecret {
    pub machine_id: MachineId,
    pub kind: String,
    pub value: String,
}

impl std::fmt::Debug for SyncedSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SyncedSecret")
            .field("machine_id", &self.machine_id)
            .field("kind", &self.kind)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SyncReport {
    pub added: usize,
    pub updated: usize,
    pub deleted: usize,
    pub hosts_added: usize,
    pub conflicts: Vec<String>,
    pub pushed: bool,
}

/// Seal a snapshot as armored text that is safe to paste or store anywhere.
pub fn seal(snapshot: &Snapshot, passphrase: &str) -> Result<String, SessionError> {
    let json = zeroize::Zeroizing::new(serde_json::to_vec(snapshot).map_err(bad_bundle)?);
    let sealed = termix_security::seal_with_passphrase(passphrase, &json)
        .map_err(|_| SessionError::Bundle("the passphrase is empty".into()))?;
    let mut text = format!("{ARMOR}\n");
    for line in sealed.as_bytes().chunks(76) {
        text.push_str(std::str::from_utf8(line).expect("base64 is ASCII"));
        text.push('\n');
    }
    Ok(text)
}

/// Open armored text from [`seal`].
pub fn open(text: &str, passphrase: &str) -> Result<Snapshot, SessionError> {
    let body = text
        .trim()
        .strip_prefix(ARMOR)
        .ok_or_else(|| SessionError::Bundle("this is not a Termix sync bundle".into()))?;
    let sealed: String = body.split_whitespace().collect();
    let json = zeroize::Zeroizing::new(
        termix_security::open_with_passphrase(passphrase, &sealed).map_err(
            |error| match error {
                termix_security::CryptoError::Decrypt => SessionError::WrongPassphrase,
                _ => SessionError::Bundle("the bundle is damaged".into()),
            },
        )?,
    );
    let snapshot: Snapshot = serde_json::from_slice(&json).map_err(bad_bundle)?;
    if snapshot.format > FORMAT {
        return Err(SessionError::Bundle(
            "this bundle was written by a newer Termix; update this device".into(),
        ));
    }
    Ok(snapshot)
}

fn bad_bundle(error: serde_json::Error) -> SessionError {
    SessionError::Bundle(format!("the bundle is not valid: {error}"))
}

/// `~/x` and `x` both mean a path under the SFTP home folder.
pub fn normalize_remote_path(path: &str) -> String {
    let path = path.trim();
    let path = path.strip_prefix("~/").unwrap_or(path);
    if path.is_empty() {
        DEFAULT_REMOTE_PATH.to_string()
    } else {
        path.to_string()
    }
}

impl Workspace {
    pub fn snapshot(&self, include_secrets: bool) -> Result<Snapshot, SessionError> {
        let machines = self.db.list_machines()?;
        let mut secrets = Vec::new();
        if include_secrets {
            for machine in &machines {
                for kind in SECRET_KINDS {
                    if let Some(bytes) = self.db.machine_secret(&self.vault, machine.id, kind)? {
                        let value = zeroize::Zeroizing::new(bytes);
                        secrets.push(SyncedSecret {
                            machine_id: machine.id,
                            kind: kind.to_string(),
                            value: String::from_utf8_lossy(&value).into_owned(),
                        });
                    }
                }
            }
        }
        Ok(Snapshot {
            format: FORMAT,
            exported_at: Utc::now(),
            deleted: self
                .db
                .deleted_machines()?
                .into_iter()
                .map(|(id, deleted_at)| Tombstone { id, deleted_at })
                .collect(),
            known_hosts: self.db.known_hosts()?,
            forwards: self.db.all_forwards()?,
            machines,
            secrets,
        })
    }

    /// Bring another device's snapshot into this one. Running it twice changes nothing.
    pub fn merge(&self, remote: &Snapshot) -> Result<SyncReport, SessionError> {
        let mut report = SyncReport::default();
        let local_deleted = self.db.deleted_machines()?;
        let deleted_here = |id: MachineId| {
            local_deleted
                .iter()
                .find(|(deleted, _)| *deleted == id)
                .map(|(_, at)| *at)
        };

        for theirs in &remote.machines {
            match self.db.machine(theirs.id)? {
                None => {
                    if deleted_here(theirs.id).is_some_and(|at| at >= theirs.updated_at) {
                        continue;
                    }
                    self.db.put_synced_machine(theirs)?;
                    report.added += 1;
                }
                Some(ours) if theirs.updated_at > ours.updated_at => {
                    self.db.put_synced_machine(theirs)?;
                    report.updated += 1;
                }
                Some(_) => {}
            }
        }

        for tombstone in &remote.deleted {
            match self.db.machine(tombstone.id)? {
                Some(ours) if ours.updated_at <= tombstone.deleted_at => {
                    self.db
                        .apply_synced_deletion(tombstone.id, tombstone.deleted_at)?;
                    report.deleted += 1;
                }
                // Edited here after it was deleted there: the edit wins.
                Some(_) => {}
                // Remember it, so this device passes the deletion on.
                None if deleted_here(tombstone.id).is_none() => {
                    self.db
                        .apply_synced_deletion(tombstone.id, tombstone.deleted_at)?;
                }
                None => {}
            }
        }

        for host in &remote.known_hosts {
            match self.db.trusted_fingerprint(&host.host, host.port)? {
                None => {
                    self.db
                        .trust_host(&host.host, host.port, &host.algorithm, &host.fingerprint)?;
                    report.hosts_added += 1;
                }
                Some(ours) if ours != host.fingerprint => report.conflicts.push(format!(
                    "{}:{} is pinned to a different host key on another device; kept this device's key",
                    host.host, host.port
                )),
                Some(_) => {}
            }
        }

        for forward in &remote.forwards {
            if self.db.machine(forward.machine_id)?.is_some() {
                self.db.put_synced_forward(forward)?;
            }
        }

        // A secret already saved here is never replaced: it may be newer than the copy.
        for secret in &remote.secrets {
            if !SECRET_KINDS.contains(&secret.kind.as_str())
                || self.db.machine(secret.machine_id)?.is_none()
                || self
                    .db
                    .machine_secret(&self.vault, secret.machine_id, &secret.kind)?
                    .is_some()
            {
                continue;
            }
            self.db.set_machine_secret(
                &self.vault,
                secret.machine_id,
                &secret.kind,
                secret.value.as_bytes(),
            )?;
        }

        self.db.log(
            None,
            "config-sync",
            &format!(
                "added {}, updated {}, deleted {}, host keys {}",
                report.added, report.updated, report.deleted, report.hosts_added
            ),
        )?;
        Ok(report)
    }

    /// Pull the bundle from the sync host, merge it, and push the merged result.
    pub async fn sync_through(
        &self,
        sftp: &Sftp,
        remote_path: &str,
        passphrase: &str,
        include_secrets: bool,
    ) -> Result<SyncReport, SessionError> {
        let path = normalize_remote_path(remote_path);
        let mut report = if sftp.exists(&path).await? {
            let bytes = sftp.read(&path).await?;
            let text = String::from_utf8(bytes)
                .map_err(|_| SessionError::Bundle("the bundle is not text".into()))?;
            self.merge(&open(&text, passphrase)?)?
        } else {
            SyncReport::default()
        };
        let sealed = seal(&self.snapshot(include_secrets)?, passphrase)?;
        if let Some((folder, _)) = path.rsplit_once('/') {
            // Already existing is the usual case; a real failure shows in the write.
            let _ = sftp.create_dir(folder).await;
        }
        // Write beside the bundle first, so an interrupted push never leaves it truncated.
        let partial = format!("{path}.part");
        sftp.write(&partial, sealed.as_bytes()).await?;
        let _ = sftp.remove_file(&path).await;
        sftp.rename(&partial, &path).await?;
        self.db
            .set_setting(crate::SYNC_LAST_AT, Some(&Utc::now().to_rfc3339()))?;
        report.pushed = true;
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use termix_core::{NewMachine, Protocol};

    fn workspace(label: &str) -> Workspace {
        let dir = std::env::temp_dir().join(format!(
            "termix-config-sync-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        Workspace::open(&dir).unwrap()
    }

    fn machine(name: &str) -> NewMachine {
        NewMachine {
            name: name.into(),
            host: format!("{name}.example"),
            port: 22,
            username: "ops".into(),
            protocol: Protocol::Ssh,
            os_hint: None,
            notes: String::new(),
            tags: vec!["prod".into()],
            group: Some("web".into()),
            persistent_shell: false,
        }
    }

    #[test]
    fn a_bundle_round_trips_and_needs_the_passphrase() {
        let desktop = workspace("seal");
        desktop.db.insert_machine(machine("web-1")).unwrap();
        let text = seal(&desktop.snapshot(false).unwrap(), "correct horse").unwrap();
        assert!(text.starts_with(ARMOR));
        assert!(!text.contains("web-1"));
        assert_eq!(open(&text, "correct horse").unwrap().machines.len(), 1);
        assert!(matches!(
            open(&text, "wrong"),
            Err(SessionError::WrongPassphrase)
        ));
        assert!(matches!(
            open("hello", "correct horse"),
            Err(SessionError::Bundle(_))
        ));
    }

    #[test]
    fn merging_adds_updates_and_is_idempotent() {
        let desktop = workspace("desktop");
        let phone = workspace("phone");
        let web = desktop.db.insert_machine(machine("web-1")).unwrap();
        desktop
            .db
            .trust_host("web-1.example", 22, "ssh-ed25519", "SHA256:aaa")
            .unwrap();

        let first = phone.merge(&desktop.snapshot(false).unwrap()).unwrap();
        assert_eq!((first.added, first.hosts_added), (1, 1));
        assert_eq!(
            phone
                .merge(&desktop.snapshot(false).unwrap())
                .unwrap()
                .added,
            0
        );

        let mut edit = machine("web-1-renamed");
        edit.host = "web-1.example".into();
        std::thread::sleep(std::time::Duration::from_millis(5));
        phone.db.update_machine(web.id, edit).unwrap();
        let back = desktop.merge(&phone.snapshot(false).unwrap()).unwrap();
        assert_eq!(back.updated, 1);
        assert_eq!(
            desktop.db.machine(web.id).unwrap().unwrap().name,
            "web-1-renamed"
        );
        // The older copy does not undo the newer one.
        let again = phone.merge(&desktop.snapshot(false).unwrap()).unwrap();
        assert_eq!(again.updated, 0);
    }

    #[test]
    fn deletions_propagate_but_lose_to_a_later_edit() {
        let desktop = workspace("del-desktop");
        let phone = workspace("del-phone");
        let gone = desktop.db.insert_machine(machine("gone")).unwrap();
        let kept = desktop.db.insert_machine(machine("kept")).unwrap();
        phone.merge(&desktop.snapshot(false).unwrap()).unwrap();

        desktop.db.delete_machine(gone.id).unwrap();
        desktop.db.delete_machine(kept.id).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        phone
            .db
            .update_machine(kept.id, machine("kept-edited"))
            .unwrap();

        let report = phone.merge(&desktop.snapshot(false).unwrap()).unwrap();
        assert_eq!(report.deleted, 1);
        assert!(phone.db.machine(gone.id).unwrap().is_none());
        assert!(phone.db.machine(kept.id).unwrap().is_some());
        // The deleted machine is not resurrected by the desktop's older view.
        desktop.merge(&phone.snapshot(false).unwrap()).unwrap();
        assert!(desktop.db.machine(gone.id).unwrap().is_none());
        assert!(desktop.db.machine(kept.id).unwrap().is_some());
    }

    #[test]
    fn a_conflicting_host_key_is_reported_not_replaced() {
        let desktop = workspace("hk-desktop");
        let phone = workspace("hk-phone");
        desktop
            .db
            .trust_host("h", 22, "ssh-ed25519", "SHA256:one")
            .unwrap();
        phone
            .db
            .trust_host("h", 22, "ssh-ed25519", "SHA256:two")
            .unwrap();
        let report = phone.merge(&desktop.snapshot(false).unwrap()).unwrap();
        assert_eq!(report.conflicts.len(), 1);
        assert_eq!(
            phone.db.trusted_fingerprint("h", 22).unwrap().as_deref(),
            Some("SHA256:two")
        );
    }

    #[test]
    fn secrets_travel_only_when_asked_and_never_overwrite() {
        let desktop = workspace("sec-desktop");
        let phone = workspace("sec-phone");
        let web = desktop.db.insert_machine(machine("web")).unwrap();
        desktop.remember_password(&web, "hunter2").unwrap();

        phone.merge(&desktop.snapshot(false).unwrap()).unwrap();
        assert!(!phone.has_saved_password(&web).unwrap());

        let with_secrets = desktop.snapshot(true).unwrap();
        assert!(!format!("{with_secrets:?}").contains("hunter2"));
        phone.merge(&with_secrets).unwrap();
        assert!(phone.has_saved_password(&web).unwrap());

        phone.remember_password(&web, "newer").unwrap();
        phone.merge(&with_secrets).unwrap();
        assert!(matches!(
            phone.saved_auth(&web).unwrap(),
            termix_ssh::Auth::Password(password) if password == "newer"
        ));
    }

    #[test]
    fn remote_paths_are_relative_to_home() {
        assert_eq!(normalize_remote_path("~/.termix/a"), ".termix/a");
        assert_eq!(normalize_remote_path("  "), DEFAULT_REMOTE_PATH);
        assert_eq!(normalize_remote_path("/srv/termix"), "/srv/termix");
    }
}
