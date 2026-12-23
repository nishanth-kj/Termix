# Roadmap

Planned work, roughly in order. Nothing here is implemented yet.

1. OS keychain for the master key (Windows Credential Manager, macOS Keychain, Android Keystore, iOS Keychain).
2. Jump hosts (`ProxyJump`).
3. Remote port forwarding (`ssh -R`) and dynamic forwarding (SOCKS).
4. SSH agent support.
5. Signed desktop installers (Windows code signing, Apple notarization) and a signed iOS build.
6. Biometric unlock on mobile.
7. Docker and Kubernetes views, only once a real API client exists.

Done in 0.2.0: local port forwarding, pooled connections, encrypted device sync, tmux session continuity, and a release pipeline.
