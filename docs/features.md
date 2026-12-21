# Features

## Backup and restore
- Captures images, volumes, bind mounts, writable layers and databases. Database capture is handled for PostgreSQL, MySQL/MariaDB, Redis/Valkey and MongoDB. PostgreSQL, MySQL, MariaDB, Redis and Valkey can also stay running while a consistent dump is taken ([online dumps](online-dumps.md), opt-in per app in the app settings). SQLite files you declare are checked and captured, and you can edit that list per service in the app settings.
- Per-app schedules, retention, and pinned backups. Backup defaults (Settings, or Apps & Schedules) hold a Full and an Incremental set (schedule, time zone, backups to keep, and for Incremental how often a full backup runs) and the type new apps use; Add app and each app's Backup schedule pick the type and can change its settings for that app. Schedules can run hourly, daily, weekly on several days, monthly or by cron, and show their next runs.
- Adding an app hides containers that are already backed up on that server, and DockNest refuses a duplicate that would back up the same container twice.
- Restore to a separate copy; DockNest does not replace a live app by itself.
- Apps started with plain `docker run` are backed up too, with a readable Compose file and env files in the encrypted backup that recreate them with the same settings.
- Restore copies, restore tests and moves keep the original's protections (read-only root, dropped capabilities, no-new-privileges, seccomp and AppArmor), or refuse with a clear reason.
- Automatic restore tests: on a schedule, DockNest restores the latest verified backup onto a test server, starts it in isolation, checks it and removes it. It can also test the copy on your second storage, never falling back to the main backup. See [restore tests](restore-tests-guide.md).
- Backup calendar: the Calendar tab on the Jobs page shows each day of the month coloured by its worst result, always with an icon and a short word, and lists what is planned next. Select a day to see its backups and restore tests; details in [backup-calendar.md](backup-calendar.md).
- Restore check: Check readiness also lists what a restore on a new server would miss, such as cron jobs and systemd timers that use the app, Docker networks it does not create itself and its certificates. Commands and values from those files are never shown. See [restore check](restore-check.md).
- Keep up to three extra copies of each backup on other storage, for example SFTP plus S3, each with its own retention.
- Download a backup as an encrypted file or as a ZIP. An increment downloads as a chain (encrypted packages plus an order file) from the backup library.
- Incremental backups (off by default, per app or for every new app in Backup defaults): a full backup, then increments that hold only the files that changed in your mounts. Every restore point still restores to a complete copy. Images are saved as before, so the saving comes from mount data. After a backup that contains folder renames, the next backup is full. See [incremental backups](incremental-backups.md).
- Optional maintenance page, designed in a visual editor, while an app is paused. For apps behind nginx on the server, DockNest sets it up, tests it on your domain and undoes it if anything fails.

## Operation
- Jobs page with transfer progress, a step timeline and plain-language error explanations.
- When a backup cannot restart an app, the app stays locked behind the maintenance page until it is healthy again, and other apps on the same server keep backing up. Review recovery names what is still wrong and lets you correct the app's health and public URL. When the next backup is due, DockNest checks the app again by itself and unlocks it once every check passes; reminders follow after 6 hours, 1 day and 3 days.
- DockNest can back up its own data to your storage. See [self-backup](docknest-self-backup.md).
- A recovery kit restores DockNest and rebuilds backups without it. See [independent recovery](independent-recovery.md).
- After every Self Backup, DockNest checks that the new recovery kit opens and holds the right key, and alerts you if it does not. See [kit check](emergency-kit.md#kit-check).
- NAS support: connect TrueNAS SCALE systems (root or a passwordless-sudo user, with a helper runtime container when the NAS has no Python), see readiness on the Map, and find the apps the NAS manages. Unraid and Synology DSM are early access: they are off by default (switches under Settings), and until you turn them on they connect as normal Linux servers with Docker. See [NAS servers](nas-servers.md).
- Recovery Guide: plain steps and the exact commands to bring every app back on a new server, as a PDF to print or keep with the emergency kit, also in Hebrew. Open it from Recovery Guide in the menu, choose the apps and what goes in, and download. A copy without logins is saved next to the recovery kit after every Self Backup. See [Recovery Guide](recovery-guide.md).
- Optional emergency kit: split access between trusted people, so that K of N of them together can open the kit with their 33-word parts, offline. Off by default; one passphrase stays the default. See [emergency kit](emergency-kit.md).
- Storage page with space per app and per destination, and growth over time. Backups can also go to Google Drive, OneDrive, Dropbox, WebDAV, an SMB share or a mounted local folder. See [cloud drives](cloud-drives.md).
- Storage check: on a weekly or monthly schedule, or on demand, DockNest reads every backup and copy on your storage and reports any that are damaged or missing. An optional space limit per storage destination removes the oldest backups DockNest no longer needs, and never the newest backup of an app or a pinned one. See [storage check](storage-check.md).
- Notification center: a bell and a Notifications page for backups, restores, restore tests, storage and system events, with unread counts, filters, Archive, and toasts for new problems. See [notifications](notifications.md).
- Clients: group apps per client and make a monthly PDF proof page, downloaded or emailed on day 1 to up to 3 recipients. See [client reports](client-reports.md).
- Server cleanup: preview the space unused Docker images, stopped containers, anonymous volumes and old build cache take, then clean after you confirm. Anything an app, backup, restore test or move still needs is kept. See [server cleanup](server-cleanup.md).
- Hardening score: each app gets a grade from A to F with a plain fix for each finding, such as a mounted Docker socket or a database port open to the network. Read-only; it never changes the app. See [hardening score](hardening-score.md).
- Backup coverage: on the Apps page and the Map, see which containers and volumes on a server no app backs up, add them as an app, or skip them on purpose with a note. It reads Docker only when you open it. Adding a plain `docker run` container previews the Compose file DockNest keeps for it.
- Portainer and Dockge stacks: adding an app finds the stack's Compose file in the manager's stacks folder and shows which manager runs it. Read-only; the manager is never changed. See [app setup](site-setup.md).
- Linked apps: each server scan shows which apps depend on each other, such as a database, network or volume they share, and which containers they use that no app backs up. Read-only and warn-only. See [linked apps](linked-apps.md).
- Update Center with an opt-in update check and click-to-update through a host updater.
- Problem reports that open a pre-filled public GitHub issue with typed values only, after you review what is shared.
- A refreshed interface (design system v2) in light and dark themes, with a layout for phones and a sign-in page where the password dots and code digits animate as you type.

## Map and moving apps
- A Map page shows your servers, their apps and your backup storage as connected nodes. Click any node for its details, such as the databases that move with an app.
- The layer control above the Map picks what it emphasises: **Apps** (servers, apps and the lines between linked apps, the default), **Backups** (where each app's backup is kept and when it last ran, with the coverage counts), **Domains** or **Alerts**. Servers and apps are always shown, and nodes you moved stay where you put them. The Map opens on Apps; pick Backups, Domains or Alerts above it. The choice is kept per person in this browser.
- **Export** on a desktop Map saves the map as you see it, as a PNG or SVG file. The file holds names and links only, with no addresses or secrets, and only the layer you are looking at.
- Select an app that has linked apps and the Map dims everything else. Editing an app with Safe Edit, removing a launched app or turning on self-heal lists the apps that may be affected first; see [linked apps](linked-apps.md).
- **Groups** collect apps under a name such as a client or a project (up to 50 groups, one group per app). Administrators create them from the app's panel or by Shift-clicking or Shift-dragging several apps on the Map. Groups show as frames, collapse to one node, and can be filtered; the collapse and filter choices are yours alone. Deleting a group never changes its apps, and Undo brings it back. Operators can see groups but not change them.
- **Notes** on an app are plain text up to 4000 characters, with an optional review date. Administrators edit them and operators read them. After the review date the app shows Needs review on the Map; it is a reminder only and sends no alert. Notes are not for passwords, and a pasted private key is refused. The Recovery Guide prints the notes.
- The "+" on a server lists apps DockNest found there that you have not added yet.
- Administrators can launch a new Docker app from a server on the Map from a Compose file or Git repository, with backups from the first day. See [launch a site](launch-site-guide.md).
- Administrators move an app to another server by dragging it to that server and pressing Save changes. DockNest shows how long the move takes and how long the app is offline, then backs up the app, tests a copy on the new server and waits for your DNS change before switching.
- The old copy is kept stopped for 7 days, so you can switch back. Removing it is never automatic. See [moving apps](moving-sites.md).
- When the new server is missing nginx, Docker, Docker Compose or certbot, DockNest can install it for you after you confirm, or show you the command to run yourself.
- Domain checks follow each domain of an app through DNS, the proxy (nginx, Nginx Proxy Manager, Caddy or Traefik), the app and its certificate, and name the broken step in plain words. On the Map they are a Domains column that you can hide, coloured by the broken step, and each app lists its domains; a domain's panel has Check again. They run when you ask and after scans, readiness checks and backups, never on a timer, and only read. Before a move, the preview lists every domain that stops working. See [domains](domains.md).

## Safe changes
- Administrators change an app's Compose file, environment values, published ports or image tag from DockNest. Each change takes a backup first, shows the maintenance page, checks the app comes up and undoes the change by itself when it does not. Environment values are write-only (they can be replaced or removed), a finished Compose change can be undone, and a change can never add privileges the app did not have. See [Safe Edit](safe-edit-guide.md).
- Self-heal (off by default): when Docker marks a container of an app unhealthy, DockNest restarts it a few times per hour at most and tells you through your alert lines. It never restarts during a backup, restore, move or change of that app, and works while DockNest is running. See [self-heal](self-heal-guide.md).

## Alerts
- Get an alert in Telegram, email, WhatsApp, Discord, Slack, Microsoft Teams, Google Chat, Mattermost, ntfy, Gotify, Pushover, Matrix or a webhook when a backup fails or passes, a scheduled backup is missed (for example DockNest was down at the time), a move finishes or needs you, a server is unreachable or low on disk, an app's certificate is about to expire or failed to renew, or a new version is out.
- Save the login once in Administration, Connections (encrypted, never shown again), then add an alert node on the Map, draw a line from DockNest, a server or an app, and pick the events. See [alerts](alerts.md).

## Security
- Keys safe: DockNest finds the encryption keys apps keep in their settings (such as Laravel `APP_KEY`, n8n, Rails, authentik, Paperless-ngx, Outline, Gitea, Nextcloud and Vaultwarden) and checks that each one is inside the last backup, without ever reading the key into DockNest. A restore test confirms the restored copy has the same keys. It also tells you when an app's Compose or env files change outside Safe Edit. See [keys safe](keys-safe.md).
- Keys safe on screen: a padlock on the Map and a Keys line on each app card show whether the keys are in the last backup; the app panel lists each key's name, place and short fingerprint (never the key), and Self Backup shows the Recovery kit check.
- Backups are encrypted with AES-256-GCM.
- Optional S3 Object Lock: backups cannot be deleted or changed until the date you set, even by DockNest.
- Append-only SFTP: DockNest detects a storage account that refuses deletes and overwrites and keeps working with it. While the storage server enforces this, ransomware that reaches DockNest cannot delete or overwrite backups already stored there (files written before need to be made read-only on the server).
- SSH host keys are pinned and checked before connecting.
- Every user signs in with a password and an authenticator app.
- API tokens: let a script start a backup or a restore test of the apps you pick, without sharing your login. Each token always expires (1 to 365 days), is shown once, works only from the `Authorization` header and cannot read backups or change anything else. See [API tokens](api-tokens.md).
- The dashboard never uses the Docker socket.
