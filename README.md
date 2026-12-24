<div align="center">
  <img src="docs/media/logo-teal.png" alt="DockNest" width="320" />
  <h3>Worry less. Sleep more. Restore anytime.</h3>
  <p><strong>Backup &amp; Restore for Self-Hosted Apps</strong></p>
  <a href="https://github.com/DahanItamar/DockNest/releases/latest"><img src="https://img.shields.io/github/v/release/DahanItamar/DockNest?style=flat-square&label=version&color=0D786C&sort=semver&display_name=tag" alt="Latest release" /></a>
  <a href="https://github.com/DahanItamar/DockNest/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/DahanItamar/DockNest/ci.yml?branch=main&style=flat-square&label=verify" alt="Verify workflow status" /></a>
  <img src="https://img.shields.io/badge/deployment-self--hosted-0D786C?style=flat-square" alt="Self-hosted" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-0D786C?style=flat-square" alt="License: AGPL-3.0" /></a>
</div>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#install">Install</a> ·
  <a href="#using-docknest">Using DockNest</a> ·
  <a href="#updating">Updating</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#support-and-contributing">Community</a> ·
  <a href="https://github.com/DahanItamar/DockNest/releases/latest">Latest release</a> ·
  <a href="https://trydocknest.com">Website</a>
</p>

<p align="center"><b>Back up the Docker apps and static sites on your Linux servers to storage you own, encrypted, and prove that each backup restores.</b></p>

<p align="center">
  <img src="docs/media/demo.gif" alt="A short tour with synthetic data: the dashboard, the Map of three servers with their apps and backup storage, a server's details, a running backup with live progress and steps, and the Backup Library" width="100%" />
</p>

## Why DockNest

<table>
  <tr>
    <td width="50%" valign="top"><b>Backups you can prove</b><br />Restore any backup to a separate copy and see that it works, with automatic restore tests and the recovery time of the last test. The live app is not overwritten.</td>
    <td width="50%" valign="top"><b>Your storage, encrypted</b><br />SFTP, S3-compatible storage (Amazon S3, Cloudflare R2, Backblaze B2, Wasabi, MinIO), a NAS, Google Drive, OneDrive, Dropbox, WebDAV or SMB. Backups are encrypted.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>See everything on one map</b><br />Servers, their apps and your backup storage on one Map. Open any node, launch apps and move an app to another server.</td>
    <td width="50%" valign="top"><b>Knows when something is wrong</b><br />Live progress and the steps of every job, plain-language errors, and alerts to Telegram, email, WhatsApp, Discord, Slack and other channels.</td>
  </tr>
</table>

## Quick start

```sh
git clone https://github.com/DahanItamar/DockNest.git
cd DockNest
npm ci
npm run setup
docker compose --profile https up -d --build
```

Set your domain in `.env` before the last step. The full steps, the published image and a local trial are under [Install](#install).

## What it does

DockNest is a self-hosted web app. It connects to your Linux servers over SSH, backs up each Docker or static nginx site to storage you own, and lets you restore any backup to a separate copy to check that it works.

| | |
| :-- | :-- |
| **Back up** | Images, volumes, bind mounts, writable layers and databases. Per-app schedules, retention, pinned backups, extra copies on other storage, an optional space limit per storage, optional incremental backups and backups on several servers at the same time. Choose per folder what is copied, stays on external storage or restores empty. The contents of network folders (NFS, SMB) are never copied; the rest of the app is. Podman, rootless Docker and TrueNAS. |
| **Restore and verify** | Restore to a separate copy, automatic restore tests with recovery time, a restore check before a move, and a scheduled storage check that finds damaged or missing backups. |
| **Watch** | Jobs page with progress, a step timeline and plain-language errors, plus a month calendar of results and planned backups. An app that could not restart stays behind the maintenance page while other apps keep backing up. |
| **Recover DockNest itself** | DockNest backs up its own data, a recovery kit restores it, and a Recovery Guide gives the steps and commands for a new server. |
| **Maintenance page** | Turn it on and off per app, with an optional time limit, choose from nine designs or make your own, and publish to all apps. |
| **Run your servers** | Map with search, a list of what needs attention and a view of what you would lose if a server or storage goes down, Safe Edit for Compose, environment, port and image changes, opt-in self-heal, server cleanup, hardening score, backup coverage, linked apps with an impact preview, Map layers and PNG/SVG export, Map groups, notes per app, and client PDF reports. |
| **Stay secure** | Encrypted backups, S3 Object Lock, append-only SFTP, pinned SSH host keys and sign-in with an authenticator app. |

Full list: [Features](docs/features.md). What changed in each version: [changelog](CHANGELOG.md) and [release notes](https://github.com/DahanItamar/DockNest/releases).

> [!NOTE]
> DockNest runs real Docker and static sites in production, and every release passes real Linux Docker tests. The [support matrix](docs/support-matrix.md) lists the tested configurations.

<details>
<summary><b>Screenshots</b> (synthetic data)</summary>
<br />

![Dashboard with synthetic apps, activity and storage metrics](docs/media/dashboard.png)

![Map page with three synthetic servers and the apps on each one](docs/media/map.png)

<table>
  <tr>
    <td width="50%"><img src="docs/media/maintenance.png" width="100%" alt="Maintenance page listing synthetic apps, with a preview of the maintenance page visitors see on one of them" /></td>
    <td width="50%"><img src="docs/media/if-this-goes-down.png" width="100%" alt="Map with a panel showing which synthetic apps are recoverable, at risk, lost or unknown if one server goes down" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/servers.png" width="100%" alt="Servers page with three synthetic servers" /></td>
    <td width="50%"><img src="docs/media/backups.png" width="100%" alt="Backup library listing recovery points per synthetic app" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/recovery-time.png" width="100%" alt="Dashboard apps list with a recovery time line under each last test" /></td>
    <td width="50%"><img src="docs/media/job-details.png" width="100%" alt="Job details for a running backup of a synthetic app, with transfer progress and a step timeline" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/cloud-drives.png" width="100%" alt="Storage page with a Google Drive destination card" /></td>
    <td width="50%"><img src="docs/media/client-report.png" width="100%" alt="Client report preview with one row per app and a Download PDF button" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/nas-server.png" width="100%" alt="Map panel of a NAS with its readiness list" /></td>
    <td width="50%"><img src="docs/media/podman-app.png" width="100%" alt="Apps page with a Podman rootless engine badge on an app" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/self-backup.png" width="100%" alt="Self Backup page with the latest recovery kit and recovery settings" /></td>
    <td width="50%"><img src="docs/media/update-center.png" width="100%" alt="Update Center showing an available update and the host updater status" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/dashboard-dark.png" width="100%" alt="Dashboard in the dark theme" /></td>
    <td width="50%"><img src="docs/media/self-backup-dark.png" width="100%" alt="Self Backup page in the dark theme" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/accent-colours.png" width="100%" alt="Settings with the five accent colours, Teal selected" /></td>
    <td width="50%"><img src="docs/media/login.png" width="100%" alt="Sign-in page with a password field showing typed dots" /></td>
  </tr>
</table>

</details>

## Requirements

| Where | What you need |
| :-- | :-- |
| DockNest host (runs the dashboard) | Linux with Docker and Docker Compose, and Node.js 24 for the one-time setup. |
| Each server you back up | Linux, Docker, Python 3.9 or newer and SSH with a key. Root access (a NAS can use a user with passwordless sudo), and free disk space for a temporary copy (or use direct streaming). |
| Backup storage | SFTP server that supports `fsync@openssh.com`, or an S3-compatible bucket. S3-compatible storage is supported: backup and restore are validated against a MinIO-compatible server, and Cloudflare R2 passed a manual run; other providers are not tested on every release. See [storage backends](docs/storage-backends.md). Since 3.0.0 also a local folder, or a cloud drive (Google Drive, OneDrive, Dropbox), WebDAV or an SMB share when DockNest runs on `linux/amd64`; see [cloud drives](docs/cloud-drives.md). |
| You | A browser and an authenticator app. |

## Install

### Build from source (default)

```sh
git clone https://github.com/DahanItamar/DockNest.git
cd DockNest
npm ci
npm run setup
```

Setup creates `.env`, `data/master.key` and `data/setup.token`. Keep them private and keep a safe copy of `data/master.key`. Without it your backups cannot be decrypted, and resetting the password does not help.

Point a domain at the host, open ports 80 and 443, and set these in `.env`:

```dotenv
APP_DOMAIN=backup.example.com
APP_ORIGIN=https://backup.example.com
SECURE_COOKIES=true
```

Start everything. Caddy obtains the HTTPS certificate:

```sh
docker compose --profile https up -d --build
```

If you already run an HTTPS reverse proxy, leave out `--profile https`. See [Deployment](docs/deployment.md).

### Published image (alternative)

Final releases are published as a signed `linux/amd64` image, `ghcr.io/dahanitamar/docknest`. Set `DOCKNEST_IMAGE` in `.env` to a tag and use `compose.override.example.yaml` as your `compose.override.yaml`. The steps and the signature check are in [Use the published image](docs/upgrading.md#use-the-published-image). On ARM hosts, build from source.

### Try it locally

```sh
npm ci
npm run setup
npm run build
npm start
```

In a second terminal run `npm run worker`, then open http://127.0.0.1:3000. On Windows PowerShell, use `npm.cmd` if `npm` is blocked.

## Using DockNest

1. **Sign in.** Use the setup token from `data/setup.token`, add your authenticator app and save the recovery codes.
2. **Connect storage** under **Storage**.
3. **Add a server** and confirm its SSH fingerprint. See [server connection](docs/server-connection.md).
4. **Add an app.** DockNest discovers Docker projects and static nginx sites; review what it found. See [app setup](docs/site-setup.md).
5. **Check readiness.** The maintenance page is optional. Without it, visitors may see an error for the few seconds a Docker app is stopped.
6. **Run a backup**, then watch it under **Jobs**.
7. **Verify and restore.** Restore a recovery point to a separate copy to confirm it works. See [recovery verification](docs/recovery-verification.md).
8. **Turn on the schedule** for the app.

Notes:

- ZIP downloads are not encrypted and can contain passwords and keys. Keep them private.
- To set or change the password on Windows, run `scripts\set-admin-password.ps1`.
- Using a Docker management UI (Arcane, Dockge, Portainer, Komodo) that mounts your projects folder? Mount it read-only, or add the label `docknest.shared-mount=ignore` to that UI's container, so backups don't refuse the apps under it and Linked apps doesn't tie it to them. See [backup format](docs/backup-format.md) and [linked apps](docs/linked-apps.md).

## Updating

Version numbers and release notes are on the [latest release](https://github.com/DahanItamar/DockNest/releases/latest) page, and in the [changelog](CHANGELOG.md).

**From the app.** Administrators have an **Update Center** page. Nothing contacts GitHub until an administrator agrees once; after that DockNest checks the public release list daily. An update starts only when an administrator confirms with the password and an authenticator code. It runs through a small root service on the host, the host updater, which you install once on the DockNest host (Linux with systemd and rootful Docker; not Docker Desktop or rootless Docker):

```sh
sudo scripts/install-updater.sh
```

**From the command line.** The updater is optional. Without it:

```sh
scripts/upgrade.sh              # newest final release
scripts/upgrade.sh --dry-run    # show the plan only
```

With the host updater installed, a command-line upgrade that cannot register the new version itself (for example a checkout not owned by root) ends by printing the `sudo scripts/install-updater.sh --repair` command to run.

Version-specific notes, rollback and exit codes: [Upgrading](docs/upgrading.md).

## Security and privacy

- Backups are encrypted, SSH host keys are pinned, and sign-in needs a password plus an authenticator app.
- Backups never copy password files, sudo rules or SSH and GPG keys, including `.ssh` and `.gnupg` folders inside mounted host folders (Docker volumes are copied whole); the job result names what was left out. Restored files never keep setuid or setgid bits.
- Update checks are off until an administrator opts in, and send nothing about your servers, apps or users. See [outbound requests](docs/security.md#update-checks-outbound-requests).
- Problem reports contain typed values only (no names, addresses, paths or error text), you review them first, and the server sends nothing. See [problem reports](docs/security.md#problem-reports).

Full model: [docs/security.md](docs/security.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Documentation

| Topic | Guides |
| :-- | :-- |
| Setup | [Deployment](docs/deployment.md) · [Server connection](docs/server-connection.md) · [App setup](docs/site-setup.md) · [Storage backends](docs/storage-backends.md) · [Storage check and space limit](docs/storage-check.md) · [Cloud drive setup](docs/cloud-drive-setup.md) · [Moving apps](docs/moving-sites.md) · [Domains](docs/domains.md) · [Safe Edit](docs/safe-edit-guide.md) · [Self-heal](docs/self-heal-guide.md) · [Alerts](docs/alerts.md) · [Server cleanup](docs/server-cleanup.md) · [Hardening score](docs/hardening-score.md) · [Linked apps](docs/linked-apps.md) · [Keys safe](docs/keys-safe.md) · [API tokens](docs/api-tokens.md) |
| Recovery | [Support matrix](docs/support-matrix.md) · [Database contracts](docs/database-contracts.md) · [Recovery verification](docs/recovery-verification.md) · [Independent recovery](docs/independent-recovery.md) · [Restore check](docs/restore-check.md) · [Restore tests](docs/restore-tests-guide.md) · [Backup calendar](docs/backup-calendar.md) · [Incremental backups](docs/incremental-backups.md) · [Self Backup](docs/docknest-self-backup.md) · [Kit check and emergency kit](docs/emergency-kit.md) · [Recovery Guide](docs/recovery-guide.md) |
| Internals | [Backup format](docs/backup-format.md) · [Remote helper](docs/remote-helper.md) · [Security](docs/security.md) · [History API](docs/history-api.md) · [Interface design](docs/design/DESIGN.md) |
| Upgrades | [Upgrading and rollback](docs/upgrading.md) · [Update Center design](docs/update-center.md) · [Host updater threat model](docs/updater-threat-model.md) · [Release validation](docs/release-validation.md) |
| Quality | [Acceptance and limits](docs/acceptance.md) · [Repository privacy](docs/repository-privacy.md) |
| Design records | [Why DockNest works the way it does](docs/design-records.md) |

## Support and contributing

- Bug or problem: open an [issue](https://github.com/DahanItamar/DockNest/issues/new/choose), or use **Report a bug** under Settings > About in the app.
- Questions and ideas: [Discussions](https://github.com/DahanItamar/DockNest/discussions).
- Security issues: privately, see [SECURITY.md](SECURITY.md).
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) covers setup and the checks every pull request runs.
- First contribution: start with a [good first issue](https://github.com/DahanItamar/DockNest/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22); comment on one to claim it.
- Credits: [CREDITS.md](CREDITS.md) thanks the people whose reports and ideas shaped DockNest.

If DockNest saves you a bad day, a ⭐ helps other self-hosters find it.

## License

[GNU AGPL-3.0](LICENSE). Bundled fonts and dependencies keep their own licenses.
