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
  <a href="#install-options">Install options</a> ·
  <a href="#first-backup">First backup</a> ·
  <a href="#updating">Updating</a> ·
  <a href="#security">Security</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#support-and-contributing">Community</a> ·
  <a href="https://github.com/DahanItamar/DockNest/releases/latest">Latest release</a> ·
  <a href="https://trydocknest.com">Website</a>
</p>

<p align="center"><b>Back up the Docker apps and static sites on your Linux servers to storage you own, encrypted, and check that they restore.</b></p>

<p align="center">
  <img src="docs/media/demo.gif" alt="A short tour with synthetic data: the dashboard, the Map of three servers with their apps and backup storage, a server's details, a running backup with live progress and steps, and the Backup Library" width="100%" />
</p>

## Why DockNest

DockNest is a self-hosted web app that connects to your Linux servers over SSH, backs up each Docker app or static nginx site, and restores it to a separate copy.

- **Test your backups.** Restore tests run on a schedule you set and record the recovery time. The live app is not overwritten.
- **Keep them on your storage.** Backups are encrypted and go to SFTP, S3-compatible storage, a local folder or a cloud drive.
- **See what needs attention.** A map of servers, apps and storage, live job progress and alerts.

New in 3.0.13: choose per folder what a backup includes, safer Remove old copy and Safe Edit on apps with mounted storage, and website backups that leave out `.ssh` and `.gnupg` folders. See the [changelog](CHANGELOG.md#3013---2026-12-27).

## Quick start

Run all these steps, and every later upgrade, as root or as the user with UID 1000 (`id -u` shows it). That user must be able to use Docker. The containers run as UID 1000, and `scripts/upgrade.sh` must be able to copy the secrets.

On a Linux host with git, Docker, Docker Compose v2 and Node.js 24, clone and check out the latest release (the `main` branch holds unreleased code):

```sh
git clone https://github.com/DahanItamar/DockNest.git
cd DockNest
git checkout "$(git tag -l 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)"
npm ci
npm run setup
```

Setup creates `.env`, `data/master.key` and `data/setup.token`. **Keep a safe copy of `data/master.key`.** Without it your backups cannot be decrypted.

Point a domain at the host and open ports 80 and 443. In `.env`, change `APP_ORIGIN` and `SECURE_COOKIES`, which setup already wrote, and add `APP_DOMAIN` (the app does not start in production without HTTPS and secure cookies):

```dotenv
APP_DOMAIN=backup.example.com
APP_ORIGIN=https://backup.example.com
SECURE_COOKIES=true
```

If you installed as root, give the two secrets to UID 1000:

```sh
chown 1000:1000 data/master.key data/setup.token
```

Start DockNest. Caddy obtains the HTTPS certificate:

```sh
docker compose --profile https up -d --build
```

## What it does

| | |
| :-- | :-- |
| **Back up** | Images, volumes, bind mounts, writable layers and databases (PostgreSQL, MySQL, MariaDB, Redis, MongoDB). Schedules, retention, pinned backups, extra copies, space limits, optional incremental backups, direct streaming and parallel backups on several servers. For each folder of a Docker app, include it or leave it out as external storage or temporary data. |
| **Restore and verify** | Restore to a separate copy, scheduled restore tests, a restore check that lists what a new server would miss, and a storage check for damaged or missing backups. |
| **Watch** | Job steps and plain-language errors, a backup calendar, and alerts by Telegram, email, WhatsApp, Discord, Slack, Teams, Google Chat, Mattermost, ntfy, Gotify, Pushover, Matrix or webhook. |
| **Run your servers** | Map with search and "If this goes down", moving apps (tested on the new server before the switch), launching apps, Safe Edit, self-heal, server cleanup, hardening score, domain checks and client PDF reports. |
| **Maintenance page** | Per app or all apps, with an optional time limit and nine designs or your own. For apps behind nginx, DockNest can set it up. |
| **Work as a team** | Administrator and operator accounts, invitations, and an Audit page. |
| **Recover DockNest** | Self Backup, a recovery kit and a printable Recovery Guide for a new server. |

Details: [Features](docs/features.md).

## Screenshots

All data is synthetic.

![Dashboard with synthetic apps, activity and storage metrics](docs/media/dashboard.png)

![Map page with three synthetic servers and the apps on each one](docs/media/map.png)

<details>
<summary><b>More screenshots</b></summary>
<br />
<table>
  <tr>
    <td width="50%"><img src="docs/media/maintenance.png" width="100%" alt="Maintenance page listing synthetic apps, with a preview of the page visitors see" /></td>
    <td width="50%"><img src="docs/media/if-this-goes-down.png" width="100%" alt="Map panel showing which synthetic apps are recoverable, at risk, lost or unknown if one server goes down" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/backups.png" width="100%" alt="Backup library listing recovery points per synthetic app" /></td>
    <td width="50%"><img src="docs/media/job-details.png" width="100%" alt="Running backup of a synthetic app with transfer progress and a step timeline" /></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/recovery-time.png" width="100%" alt="Dashboard apps list with a recovery time under each last test" /></td>
    <td width="50%"><img src="docs/media/servers.png" width="100%" alt="Servers page with three synthetic servers" /></td>
  </tr>
</table>
</details>

## Requirements

| Where | What you need |
| :-- | :-- |
| DockNest host | Linux, git, Docker, Docker Compose v2 (2.24 or newer for the published image) and Node.js 24 for setup. A domain for HTTPS. |
| Each server you back up | Linux with Docker or Podman (rootful or rootless), Python 3.9 or newer and root SSH with a key. Free disk space for a temporary copy, unless the app streams directly. |
| NAS as a server | TrueNAS SCALE 24.10 or newer may use a user with passwordless sudo. Synology and Unraid support is early access and off by default in Settings; until then they connect as normal Linux servers with Docker. See [NAS servers](docs/nas-servers.md). |
| Backup storage | An SFTP server with `fsync@openssh.com`, or S3-compatible storage. A local folder works on any architecture once it is mounted into the containers and listed in `DOCKNEST_LOCAL_STORAGE`. Google Drive, OneDrive, Dropbox, WebDAV and SMB need rclone, which only the `linux/amd64` image includes. Google Drive, OneDrive and Dropbox have not been tested with real accounts yet. See [storage backends](docs/storage-backends.md) and [cloud drives](docs/cloud-drives.md). |
| You | A browser and an authenticator app. |

Tested configurations: [support matrix](docs/support-matrix.md). A release is published only after its commit passes the full CI run, including Linux Docker integration tests, and an upgrade from a v2.0.0 installation on real Docker.

## Install options

The [quick start](#quick-start) builds from source with Caddy for HTTPS. The other options:

- **Your own reverse proxy.** Leave out `--profile https` and proxy HTTPS to `127.0.0.1:3000` (change the port with `HOST_PORT`). Keep `APP_DOMAIN` set in `.env`; Compose requires it. See [Deployment](docs/deployment.md).
- **Published image.** A signed `linux/amd64` image, `ghcr.io/dahanitamar/docknest`. You still need the clone, setup, `.env` and secrets above. Check out the tag that matches the image, then follow [Use the published image](docs/upgrading.md#use-the-published-image).
- **ARM hosts.** Build from source. rclone is not included.
- **Local trial.** Needs git and Node.js 24, not Docker. After cloning, run `npm ci`, `npm run setup`, `npm run build` and `npm start`, run `npm run worker` in a second terminal, and open http://127.0.0.1:3000. On Windows PowerShell, use `npm.cmd` if `npm` is blocked.

## First backup

1. Open your domain. Enter your name, email, a password of 12 to 128 characters and the token from `data/setup.token`. Add your authenticator app and save the recovery codes.
2. Under **Storage**, connect a destination.
3. Under **Servers**, add a server. Run the command shown on it, paste its JSON report (it carries the SSH fingerprint) and choose **Test connection & save**. See [server connection](docs/server-connection.md).
4. Under **Apps & Schedules**, choose **Add app** and review what DockNest found. See [app setup](docs/site-setup.md).
5. Choose **Back up now** and follow it under **Jobs**.
6. Under **Backups**, choose **Restore** to restore into a separate copy and check it.
7. Turn on the app's **Schedule**.

Good to know:

- An app can be unavailable while it is stopped for a backup. With direct streaming it stays stopped through transfer and verification. The maintenance page is optional.
- ZIP downloads are not encrypted and can contain passwords and keys. Incremental backups have no ZIP download.
- If a management UI such as Portainer or Dockge mounts your projects folder, mount it read-only, or set the label `docknest.shared-mount=ignore` on that container (a label inherited from its image does not count). See [backup format](docs/backup-format.md).
- Change the password under **Access**. `scripts\set-admin-password.ps1` is only for a local Windows run without Docker.

## Updating

Administrators have an **Update Center**. The update check is off until an administrator agrees; after that DockNest checks the public release list daily. An update starts only when an administrator confirms with the password and an authenticator code. It needs the host updater, installed once on a Linux host with systemd and rootful Docker:

```sh
sudo scripts/install-updater.sh
```

Without it, upgrade from the command line:

```sh
scripts/upgrade.sh --dry-run    # show the plan only
scripts/upgrade.sh              # newest final release
```

Version notes, rollback and exit codes: [Upgrading](docs/upgrading.md).

## Security

- Backups are encrypted with AES-256-GCM on the DockNest host, with `data/master.key`. The same key seals stored SSH keys and credentials.
- SSH host keys are pinned, and sign-in needs the password and an authenticator app. All accounts share one system password; each person has their own authenticator.
- **Not encrypted:** the DockNest database as a whole (names, addresses, history), ZIP downloads and the temporary staged copy on the source server.
- **Left out of backups:** system password databases, sudoers, SSH host keys, `/root/.ssh`, and `.ssh` and `.gnupg` folders in mounted host folders and static website folders. A mounted folder that holds protected system paths, such as `/etc` or `/root`, is left out as a whole: the backup keeps an empty placeholder and lists it. A static website folder, Compose file or configuration file in such a place is refused.
- **Copied:** other secrets such as `.env` files and TLS keys, and whole Docker volumes and images. Static website folders are copied without any `.ssh` or `.gnupg` folders inside them.
- Restore removes setuid, setgid and file capabilities from restored files (not from folders or Docker images).
- S3 Object Lock and append-only SFTP are optional and depend on your storage.
- Problem reports hold fixed values by default. You can tick to add redacted error lines. You review the report, and the DockNest server sends nothing.
- Update checks are opt-in and send nothing about your servers, apps or users. Other outbound traffic happens only for what you configure or use.

Full model: [docs/security.md](docs/security.md). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Documentation

| Topic | Guides |
| :-- | :-- |
| Setup | [Deployment](docs/deployment.md) · [Server connection](docs/server-connection.md) · [NAS servers](docs/nas-servers.md) · [App setup](docs/site-setup.md) · [Storage backends](docs/storage-backends.md) · [Cloud drives](docs/cloud-drives.md) · [Cloud drive setup](docs/cloud-drive-setup.md) · [Alerts](docs/alerts.md) · [Notifications](docs/notifications.md) · [API tokens](docs/api-tokens.md) |
| Backup and recovery | [Support matrix](docs/support-matrix.md) · [Database contracts](docs/database-contracts.md) · [Online dumps](docs/online-dumps.md) · [Incremental backups](docs/incremental-backups.md) · [Backup copies](docs/backup-copies.md) · [Backup calendar](docs/backup-calendar.md) · [Storage check and space limit](docs/storage-check.md) · [Recovery verification](docs/recovery-verification.md) · [Restore tests](docs/restore-tests-guide.md) · [Restore check](docs/restore-check.md) · [Independent recovery](docs/independent-recovery.md) · [Self Backup](docs/docknest-self-backup.md) · [Kit check and emergency kit](docs/emergency-kit.md) · [Recovery Guide](docs/recovery-guide.md) |
| Running apps | [Moving apps](docs/moving-sites.md) · [Domains](docs/domains.md) · [Launch a site](docs/launch-site-guide.md) · [Safe Edit](docs/safe-edit-guide.md) · [Self-heal](docs/self-heal-guide.md) · [Server cleanup](docs/server-cleanup.md) · [Hardening score](docs/hardening-score.md) · [Linked apps](docs/linked-apps.md) · [Keys safe](docs/keys-safe.md) · [Client reports](docs/client-reports.md) |
| Upgrades | [Upgrading and rollback](docs/upgrading.md) · [Update Center design](docs/update-center.md) · [Host updater threat model](docs/updater-threat-model.md) · [Release validation](docs/release-validation.md) |
| Internals | [Backup format](docs/backup-format.md) · [Remote helper](docs/remote-helper.md) · [Security](docs/security.md) · [History API](docs/history-api.md) · [Interface design](docs/design/DESIGN.md) · [Design records](docs/design-records.md) |

## Support and contributing

- Bug or problem: open an [issue](https://github.com/DahanItamar/DockNest/issues/new/choose), or use **Report a bug** under Settings > About in the app.
- Questions and ideas: [Discussions](https://github.com/DahanItamar/DockNest/discussions).
- Security issues: privately, see [SECURITY.md](SECURITY.md).
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) covers setup and the checks every pull request runs. A [good first issue](https://github.com/DahanItamar/DockNest/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) is a place to start; comment to claim it.
- Credits: [CREDITS.md](CREDITS.md).

If DockNest saves you a bad day, a ⭐ helps other self-hosters find it.

## License

[GNU AGPL-3.0-only](LICENSE), with one additional term under section 7(b) in [NOTICE](NOTICE): visitor-facing pages that DockNest or a modified version displays must keep "Powered by DockNest" and its link. Bundled fonts and dependencies keep their own licenses.
