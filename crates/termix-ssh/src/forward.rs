//! Local port forwarding (`ssh -L`).
//!
//! A listener on this device accepts TCP connections and carries each one to
//! `target_host:target_port` as seen from the server, through a `direct-tcpip`
//! channel. Only loopback addresses can be bound, so a forward never exposes
//! the remote service to the rest of the local network.

use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::net::TcpListener;
use tokio::task::{JoinHandle, JoinSet};

use crate::{SshError, SshSession};

/// What to forward. `bind_port` 0 asks the OS for a free port.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForwardSpec {
    pub bind_address: String,
    pub bind_port: u16,
    pub target_host: String,
    pub target_port: u16,
}

impl ForwardSpec {
    pub fn validate(&self) -> Result<IpAddr, SshError> {
        let address = match self.bind_address.trim() {
            "" | "localhost" => IpAddr::from([127, 0, 0, 1]),
            other => other
                .parse::<IpAddr>()
                .map_err(|_| SshError::Message(format!("{other} is not an IP address")))?,
        };
        if !address.is_loopback() {
            return Err(SshError::Message(
                "forwards can only listen on a loopback address such as 127.0.0.1".into(),
            ));
        }
        if self.target_host.trim().is_empty() {
            return Err(SshError::Message("the target host is empty".into()));
        }
        if self.target_port == 0 {
            return Err(SshError::Message("the target port must be 1-65535".into()));
        }
        Ok(address)
    }
}

/// A running forward. Dropping it stops the listener and every connection.
pub struct LocalForward {
    pub local_addr: SocketAddr,
    pub spec: ForwardSpec,
    connections: Arc<AtomicU64>,
    task: JoinHandle<()>,
}

impl LocalForward {
    /// Connections accepted since the forward started.
    pub fn connections(&self) -> u64 {
        self.connections.load(Ordering::Relaxed)
    }

    /// False once the listener stopped, for example because the SSH session ended.
    pub fn is_running(&self) -> bool {
        !self.task.is_finished()
    }
}

impl Drop for LocalForward {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Start forwarding. The session is shared, so the same connection can also
/// carry a terminal or SFTP while the forward runs.
pub async fn forward_local(
    session: Arc<SshSession>,
    spec: ForwardSpec,
) -> Result<LocalForward, SshError> {
    let address = spec.validate()?;
    let listener = TcpListener::bind((address, spec.bind_port)).await?;
    let local_addr = listener.local_addr()?;
    let connections = Arc::new(AtomicU64::new(0));
    let counter = connections.clone();
    let (host, port) = (spec.target_host.clone(), spec.target_port);
    let task = tokio::spawn(async move {
        // Owning the connection tasks here means aborting the listener ends them too.
        let mut open = JoinSet::new();
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let (mut stream, peer) = match accepted {
                        Ok(pair) => pair,
                        Err(error) => {
                            tracing::warn!(%error, "forward listener failed");
                            break;
                        }
                    };
                    if session.is_closed() {
                        break;
                    }
                    counter.fetch_add(1, Ordering::Relaxed);
                    let (session, host) = (session.clone(), host.clone());
                    open.spawn(async move {
                        let channel = session
                            .handle()
                            .channel_open_direct_tcpip(
                                host.as_str(),
                                u32::from(port),
                                peer.ip().to_string(),
                                u32::from(peer.port()),
                            )
                            .await;
                        match channel {
                            Ok(channel) => {
                                let mut remote = channel.into_stream();
                                let _ = tokio::io::copy_bidirectional(&mut stream, &mut remote).await;
                            }
                            Err(error) => {
                                tracing::warn!(%error, %host, port, "server refused the forwarded connection");
                            }
                        }
                    });
                }
                Some(_) = open.join_next(), if !open.is_empty() => {}
            }
        }
    });
    Ok(LocalForward {
        local_addr,
        spec,
        connections,
        task,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(bind: &str) -> ForwardSpec {
        ForwardSpec {
            bind_address: bind.into(),
            bind_port: 0,
            target_host: "127.0.0.1".into(),
            target_port: 5432,
        }
    }

    #[test]
    fn only_loopback_can_be_bound() {
        assert!(spec("127.0.0.1").validate().is_ok());
        assert!(spec("localhost").validate().is_ok());
        assert!(spec("").validate().is_ok());
        assert!(spec("::1").validate().is_ok());
        assert!(spec("0.0.0.0").validate().is_err());
        assert!(spec("192.168.1.4").validate().is_err());
        assert!(spec("example.com").validate().is_err());
    }

    #[test]
    fn target_must_be_complete() {
        let mut missing_host = spec("127.0.0.1");
        missing_host.target_host = " ".into();
        assert!(missing_host.validate().is_err());
        let mut missing_port = spec("127.0.0.1");
        missing_port.target_port = 0;
        assert!(missing_port.validate().is_err());
    }
}
