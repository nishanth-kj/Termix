# Protocols

| Protocol | Backend | Notes |
| --- | --- | --- |
| SSH | russh 0.65 | Direct TCP only. No jump hosts or proxy commands |
| SSH local forwarding | russh `direct-tcpip` | Loopback listeners only |
| SFTP | russh-sftp 3 | Subsystem on an authenticated session |
| Local terminal | portable-pty | The user's shell, desktop only |
| SSH remote and dynamic forwarding | none | Not implemented |
| RDP | none | `Capability::Rdp` is `NotImplemented` |
| VNC | none | `NotImplemented` |
| Telnet | none | `NotImplemented` |
| Serial | none | `NotImplemented` |
