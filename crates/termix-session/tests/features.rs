//! The features added for multi-device use, end to end against the
//! in-process SSH server: forwarding, pasted keys, persistent terminals, text
//! editing over SFTP, and config sync between two devices.

// Shared with ssh_integration.rs, which uses the parts this file does not.
#[allow(dead_code)]
mod support;

use std::sync::Arc;
use std::time::Duration;

use russh::keys::{Algorithm, PrivateKey};
use support::{start_server, temp_dir, TestServer, PASSWORD};
use termix_core::{Machine, NewMachine, Protocol};
use termix_session::config_sync::DEFAULT_REMOTE_PATH;
use termix_session::{check_command, SessionError, Workspace, PERSISTENT_SHELL_COMMAND};
use termix_sftp::Sftp;
use termix_ssh::forward::{forward_local, ForwardSpec};
use termix_ssh::{Auth, SshSession};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn new_machine(port: u16) -> NewMachine {
    NewMachine {
        name: "box".into(),
        host: "127.0.0.1".into(),
        port,
        username: "ops".into(),
        protocol: Protocol::Ssh,
        os_hint: None,
        notes: String::new(),
        tags: vec!["test".into()],
        group: Some("lab".into()),
        persistent_shell: false,
    }
}

async fn device(server: &TestServer, label: &str) -> (Workspace, Machine) {
    let workspace = Workspace::open(&temp_dir(label)).unwrap();
    let machine = workspace
        .db
        .insert_machine(new_machine(server.port))
        .unwrap();
    (workspace, machine)
}

async fn connect(workspace: &Workspace, machine: &Machine, server: &TestServer) -> SshSession {
    workspace
        .connect(
            machine,
            Auth::Password(PASSWORD.into()),
            Some(&server.fingerprint),
        )
        .await
        .unwrap()
}

fn client_key() -> PrivateKey {
    PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap()
}

#[tokio::test]
async fn local_forward_carries_traffic_through_the_server() {
    let server = start_server(client_key().public_key().clone()).await;
    let (workspace, machine) = device(&server, "forward").await;
    let session = Arc::new(connect(&workspace, &machine, &server).await);

    // A service only the server can reach in a real deployment.
    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let service_port = service.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = service.accept().await {
            tokio::spawn(async move {
                let mut buffer = [0u8; 64];
                let read = stream.read(&mut buffer).await.unwrap();
                stream.write_all(b"pong:").await.unwrap();
                stream.write_all(&buffer[..read]).await.unwrap();
            });
        }
    });

    let forward = forward_local(
        session.clone(),
        ForwardSpec {
            bind_address: "127.0.0.1".into(),
            bind_port: 0,
            target_host: "127.0.0.1".into(),
            target_port: service_port,
        },
    )
    .await
    .unwrap();
    assert!(forward.local_addr.ip().is_loopback());

    for round in 0..2 {
        let mut client = tokio::net::TcpStream::connect(forward.local_addr)
            .await
            .unwrap();
        client
            .write_all(format!("ping{round}").as_bytes())
            .await
            .unwrap();
        let mut reply = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), client.read_to_end(&mut reply))
            .await
            .expect("forwarded reply")
            .unwrap();
        assert_eq!(reply, format!("pong:ping{round}").as_bytes());
    }
    assert_eq!(forward.connections(), 2);
    assert!(forward.is_running());

    let address = forward.local_addr;
    drop(forward);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(tokio::net::TcpStream::connect(address).await.is_err());
}

#[tokio::test]
async fn a_forward_refuses_to_listen_beyond_loopback() {
    let server = start_server(client_key().public_key().clone()).await;
    let (workspace, machine) = device(&server, "forward-lan").await;
    let session = Arc::new(connect(&workspace, &machine, &server).await);
    let refused = forward_local(
        session,
        ForwardSpec {
            bind_address: "0.0.0.0".into(),
            bind_port: 0,
            target_host: "127.0.0.1".into(),
            target_port: 80,
        },
    )
    .await;
    assert!(refused.is_err());
}

#[tokio::test]
async fn a_pasted_key_signs_in_and_can_be_saved_encrypted() {
    let key = client_key();
    let server = start_server(key.public_key().clone()).await;
    let (workspace, machine) = device(&server, "pasted-key").await;
    let text = key
        .to_openssh(russh::keys::ssh_key::LineEnding::LF)
        .unwrap()
        .to_string();

    workspace
        .connect(
            &machine,
            Auth::PrivateKeyData {
                key: text.clone(),
                passphrase: None,
            },
            Some(&server.fingerprint),
        )
        .await
        .unwrap();

    assert!(matches!(
        workspace.remember_key(&machine, "not a key"),
        Err(SessionError::Key(_))
    ));
    workspace.remember_key(&machine, &text).unwrap();
    assert!(workspace.has_saved_key(&machine).unwrap());
    // The saved key is preferred over a saved password, and it works.
    workspace.remember_password(&machine, "wrong").unwrap();
    let auth = workspace.saved_auth(&machine).unwrap();
    assert!(matches!(auth, Auth::PrivateKeyData { .. }));
    workspace.connect(&machine, auth, None).await.unwrap();
    workspace.forget_key(&machine).unwrap();
    assert!(!workspace.has_saved_key(&machine).unwrap());
}

#[tokio::test]
async fn a_persistent_terminal_asks_the_server_for_tmux() {
    let server = start_server(client_key().public_key().clone()).await;
    let (workspace, machine) = device(&server, "tmux").await;
    let session = connect(&workspace, &machine, &server).await;
    let mut shell = session
        .open_shell_with(80, 24, Some(PERSISTENT_SHELL_COMMAND))
        .await
        .unwrap();
    // The test server answers any command with "hello" and closes.
    let mut seen = Vec::new();
    while let Ok(Ok(Some(chunk))) =
        tokio::time::timeout(Duration::from_secs(5), shell.read_some()).await
    {
        seen.extend_from_slice(&chunk);
    }
    assert_eq!(seen, b"hello\n");
    let executed = server.executed.lock().unwrap().clone();
    assert!(executed
        .iter()
        .any(|command| command.contains("tmux new-session -A -s termix")));
}

#[tokio::test]
async fn pooled_commands_still_check_for_destructive_commands_first() {
    assert!(matches!(
        check_command("rm -rf /srv/data", false),
        Err(SessionError::NeedsConfirmation)
    ));
    assert_eq!(
        check_command("rm -rf /tmp/x", true).unwrap(),
        "rm -rf /tmp/x"
    );
    assert_eq!(check_command("uptime", false).unwrap(), "uptime");
}

#[tokio::test]
async fn writing_a_shorter_file_replaces_the_old_contents() {
    let server = start_server(client_key().public_key().clone()).await;
    let (workspace, machine) = device(&server, "sftp-write").await;
    let session = connect(&workspace, &machine, &server).await;
    let sftp = Sftp::open(&session).await.unwrap();
    assert!(!sftp.exists("notes.txt").await.unwrap());
    sftp.write("notes.txt", b"a long first version")
        .await
        .unwrap();
    sftp.write("notes.txt", b"short").await.unwrap();
    assert_eq!(sftp.read("notes.txt").await.unwrap(), b"short");
    assert_eq!(sftp.size("notes.txt").await.unwrap(), 5);
    assert!(sftp.exists("notes.txt").await.unwrap());
}

#[tokio::test]
async fn two_devices_sync_through_a_bundle_on_the_server() {
    let server = start_server(client_key().public_key().clone()).await;
    let (desktop, host_on_desktop) = device(&server, "sync-desktop").await;
    let mut extra = new_machine(2222);
    extra.name = "db".into();
    extra.host = "db.internal".into();
    let db = desktop.db.insert_machine(extra).unwrap();

    // The desktop pushes first; nothing is on the server yet.
    let session = connect(&desktop, &host_on_desktop, &server).await;
    let sftp = Sftp::open(&session).await.unwrap();
    let first = desktop
        .sync_through(&sftp, DEFAULT_REMOTE_PATH, "a long sync phrase", false)
        .await
        .unwrap();
    assert!(first.pushed);
    assert_eq!(first.added, 0);
    let stored = std::fs::read_to_string(server.files.join(".termix/sync.bundle")).unwrap();
    assert!(stored.starts_with("TERMIX-SYNC-1"));
    assert!(
        !stored.contains("db.internal"),
        "the server sees only ciphertext"
    );

    // The phone only knows the sync host. It learns everything else.
    let (phone, host_on_phone) = device(&server, "sync-phone").await;
    let session = connect(&phone, &host_on_phone, &server).await;
    let sftp = Sftp::open(&session).await.unwrap();
    assert!(matches!(
        phone
            .sync_through(&sftp, DEFAULT_REMOTE_PATH, "a wrong phrase", false)
            .await,
        Err(SessionError::WrongPassphrase)
    ));
    let pulled = phone
        .sync_through(&sftp, DEFAULT_REMOTE_PATH, "a long sync phrase", false)
        .await
        .unwrap();
    // Both devices added the sync host separately, so each has its own copy of it.
    assert_eq!(pulled.added, 2);
    assert!(phone.db.machine(db.id).unwrap().is_some());

    // A deletion on the phone reaches the desktop on its next sync.
    phone.db.delete_machine(db.id).unwrap();
    phone
        .sync_through(&sftp, DEFAULT_REMOTE_PATH, "a long sync phrase", false)
        .await
        .unwrap();
    let session = connect(&desktop, &host_on_desktop, &server).await;
    let sftp = Sftp::open(&session).await.unwrap();
    let back = desktop
        .sync_through(&sftp, DEFAULT_REMOTE_PATH, "a long sync phrase", false)
        .await
        .unwrap();
    assert_eq!(back.deleted, 1);
    assert!(desktop.db.machine(db.id).unwrap().is_none());
    assert!(!server.files.join(".termix/sync.bundle.part").exists());
}
