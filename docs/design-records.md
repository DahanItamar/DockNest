# Design records

These notes explain why DockNest works the way it does. Each one records the decisions behind a feature.

- [Alert channels](alert-channels.md) — how DockNest sends alerts to Telegram, email, WhatsApp and ten more places, and where their logins live.
- [Backup copies](backup-copies.md) — how an app can keep extra copies of each backup on other storage, and use its own main destination.
- [Client reports](client-reports-adr.md) — monthly PDF proof pages per client, showing the backups and care they pay for.
- [Cloud drives](cloud-drives-adr.md) — using Google Drive, OneDrive, Dropbox, WebDAV, an SMB share or a local folder as backup storage.
- [Linked apps](linked-apps-adr.md) — how apps on one server depend on each other through a shared database, network or volume.
- [MongoDB](mongodb-adr.md) — adding MongoDB backups, and giving each database engine its own module.
- [NAS servers](nas-servers-adr.md) — running DockNest against Unraid, Synology DSM and TrueNAS SCALE boxes.
- [Podman and rootless Docker](podman-rootless-adr.md) — backing up apps that run without a root Docker daemon.
- [Recovery time](recovery-time-adr.md) — measuring how long an app is down while a backup comes back.
- [Restore tests](restore-tests.md) — restoring a backup on a test server on a schedule, to prove it would come back.
- [Safe Edit](safe-edit.md) — changing an app's Compose file, environment, ports or image tag, with a backup first and a rollback when it fails.
- [Self-heal](self-heal.md) — restarting a container that fails its health check, a few times at most, then alerting.
- [Launch a site](launch-site.md) — creating a new backed-up HTTPS site from the Map, from a Compose file or a Git repository.
- [Coverage and restore check](coverage-and-restore-check.md) — backing up plain containers, and listing what a restore on a fresh server would miss.
