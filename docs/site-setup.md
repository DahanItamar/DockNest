# App setup

Choose **Add app**, select the source server, and search by domain, project or container. Discovery includes stopped Docker services and static nginx websites with an `index.html` document root. Docker project labels suggest membership; review all services and shared data before saving.

**Containers that are already backed up.** Discovery hides containers that another app on the same server already backs up, so the same container is not captured twice. When only part of a Compose project is covered, the project is still listed with just its free services, and a note says that the other services belong to an existing app. When every discovered container is already covered, the dialog says so instead of listing anything. If a request would still back up a container that belongs to another app (for example through the API or a stale dialog), the server refuses it with a message that names that app. To change which app owns a container, edit or remove the existing app first.

## Docker websites

Published web ports suggest the internal health URL. nginx proxy routes suggest domains. Enter a public page returning HTTP 200: a redirecting homepage may need `/login`. Keep this separate from the internal application health endpoint. Existing saved URLs remain unchanged when editing.

Compose files and their `.env` / `env_file` references are detected inside the project's directories. Safe links within those directories are resolved to regular files; file contents are never returned to the browser. Review additional dependencies and configuration files that discovery cannot infer. PostgreSQL/MySQL profiles require matching clean-shutdown evidence; Generic requires an explicit application review and zero exit codes during actual capture.

**Portainer and Dockge stacks (since 3.0.0).** Portainer and Dockge run `docker compose` inside their own container, so a stack's Compose labels name its folder as that container sees it, for example `/data/compose/7` for Portainer. Discovery recognises the manager by its image (`portainer/portainer-ce`, `portainer/portainer-ee` or `louislam/dockge`), reads where its stacks folder is mounted (Portainer's data volume, or the folder set by `DOCKGE_STACKS_DIR`, `/opt/stacks` by default) and fills in the stack's Compose file at its path on the server, such as `/var/lib/docker/volumes/portainer_data/_data/compose/7/docker-compose.yml`. The app card shows **Managed by Portainer** or **Managed by Dockge**. DockNest only reads the manager's image, mounts and stacks setting; it never calls, stops or changes Portainer or Dockge. A label path that leaves the stacks folder (for example with `..`) maps to nothing, and the mapped folder goes through the same checks as any project folder: no symbolic links, no system folders, and browsing stays inside it. Stacks a Portainer agent runs on another server are not on this server and are not mapped. Environment values a manager keeps in its own database are not files; add an `.env` file to the stack if the backup needs them.

Temporary RAM folders (`tmpfs`) are listed in the wizard for information. Docker empties them on every container restart, so a backup has nothing to capture there and a restore recreates them empty with their original size, mode and flags. Database and uploaded content must be in persistent mounts. A RAM folder at an unusual path, or with mount options DockNest does not recognize, stops the backup with a message naming the container and folder.

Connect **Storage** and use **Check readiness**.

**Maintenance page (optional).** While a Docker app's containers are stopped for a backup, visitors can see a friendly "back in a minute" page instead of an error. When you add an app, **Show a maintenance page during backups** is ticked. For an existing app, run **Check readiness** and choose **Set up maintenance page** next to the maintenance check (administrators only). DockNest then:

1. copies the page from **Maintenance** to the server,
2. writes its own file `/etc/nginx/docknest/<site id>.conf` and adds one `include` line after `server_name` in each nginx server block that serves the app's domain (blocks that only redirect are left alone),
3. runs `nginx -t` and reloads nginx,
4. switches the page on, checks that your domain answers with the maintenance page, switches it off, and checks that the app answers normally,
5. only then marks the app ready.

If any step fails, DockNest puts every file back and reloads nginx. The app is still added and its backups still run without the page. Automatic setup needs nginx running on the server itself. For Caddy, Traefik, Nginx Proxy Manager or nginx inside a container, integrate the page by hand; without it, backups still work. Readiness reads configuration, health, proxy markers and storage metadata; it does not stop services or prove a real backup/restore. Docker capture still verifies clean stopping, maintenance activation, recovery and encrypted transfer. Unsupported devices, external volumes, shared writers, escaping links and privileged configurations remain blocked. Saved Compose files need review before a separate production cutover.

### Turn maintenance on yourself

Open **Maintenance**, pick the app and choose **Turn on** or **Turn off**. When you turn it on you can also choose a time limit. Both run as a job of that app; **Jobs** shows the result. While a backup or another job of the same app runs, DockNest refuses with "A job of this app is running. Try again when it ends." Jobs of other apps do not matter.

- **On** needs a page that is set up. DockNest checks that visitors get the page and that the app's health address does not show the page itself. If either check fails, it opens the app again and says why. An app that is unhealthy can still be put in maintenance.
- **Off** checks the app's health and its public address first. If a check fails, the page stays up. The containers that ran when you turned maintenance on must run again and be healthy; a one-time container that had finished, or one you had stopped, is not needed. A container DockNest did not see then, for example because you changed its name in the app's settings, must run too, unless it is a one-time container that finished without an error. If DockNest does not know which ran (the page was already on, or an earlier version turned it on), all containers of the app must run.
- **Open anyway** skips those two checks. It is possible only after a normal Off of the app failed on them, for example when one of its containers is gone. If it does not reach the app, try a normal Off again first. It is never used by the time limit, by backups or by any other automatic step, and it has its own entry in the history.
- A page you turned on stays on until you turn it off or its time limit ends. Backups, their watchdog, moves and Safe Edit leave it on. This also holds for boot recovery installed by this version or later.
- While it is on, the app cannot be removed, moved, or given another server, domain or maintenance folder. If its server cannot be reached, you can remove the app or give it another server after you confirm that the maintenance page may still be showing on the old one. DockNest asks the server once more at that moment and refuses when it answers.

**Time limit.** There is none unless you ask for one. At the limit DockNest checks the app's health for up to a minute, opens it and checks the public address. If that fails, the page stays up, one alert is sent ([Maintenance did not end](alerts.md)), and DockNest tries again after 1, 5, 15, 30 and 60 minutes. Then it waits for you; if the server could not be reached, it goes on when the server answers again.

| When the limit is reached | What happens |
| --- | --- |
| A backup of the app is running | The app is opened after that backup, before its next one |
| Another DockNest task holds the app on the server | DockNest tries again every minute. Only after 15 minutes this counts as a failed try |
| The server never confirmed that maintenance is on | One alert. When the server answers and the page is on, the normal end runs |
| A job of the app needs attention | The page stays up until that job is solved |
| DockNest is off or restarts | The page stays up; DockNest continues when it is back |
| The clock of DockNest or of the server jumps | The time that really passed on the server counts, so the page does not end early |

**What DockNest knows.** DockNest asks the server for the real state after its own work, after a change of the app's settings, and when someone asks for a check. When the server does not answer, the state is unknown and the last known state is kept beside it. After a change whose result is unknown, after a failed backup and after an upgrade, DockNest asks again after half a minute, then after 1, 5, 15, 30 and 60 minutes, and then every hour until the server answers. Otherwise it does not poll.

On the **Maintenance** page you can change the time limit of a page that is on, choose **Check now** for an app and **Publish to all apps**. These use the routes below; signed-in users can also call them directly, and each has a limit per person:

| Route | Body | Answer |
| --- | --- | --- |
| `GET /api/maintenance/apps` | | State, time limit and last results of each app |
| `POST /api/maintenance/check` | `{ "siteIds": [...] }`, or empty for all | 202 |
| `POST /api/maintenance/publish` | `{ "siteIds": [...] }`, or empty for all | 202; the result per app is in the list |
| `POST /api/sites/:id/maintenance` | `{ "enabled": true, "limitMinutes": 60, "publishFirst": true }`; only `enabled` is required. `{ "enabled": false, "openAnyway": true }` opens the app without its checks | 202, or 409 with the reason |
| `PATCH /api/sites/:id/maintenance/limit` | `{ "limitMinutes": 60 }` counted from now, or `null` for no limit | The new end |
| `DELETE /api/sites/:id` (administrators) | `{ "maintenancePageMayStay": true }` only when maintenance is on and the server cannot be reached | The answer and the history repeat that the page may stay |
| `PATCH /api/sites/:id` with another server | The same field beside the settings, for the same case | The app; the history says that the page may stay |

## Coverage

Coverage shows, per server, every container and volume and whether an app backs it up.

1. Open **Apps & Schedules** and the **Coverage** panel, then pick a server. DockNest scans it when you open the
   panel; **Scan again** checks it again. Nothing runs in the background.
2. Each item is **Backed up** (with its app), **First backup pending** (it is in an app whose latest verified backup
   does not hold it yet), **Not backed up**, or **Skipped**. A volume follows the app whose container mounts it.
   DockNest's own restore copies, restore test copies and move test copies are not listed.
3. For something not backed up, **Add app** opens the add flow with it already selected. For something you leave out
   on purpose, **Skip** asks for an optional note (one line, up to 200 characters); **Unskip** brings it back. A server
   holds up to 1000 skipped items. Skips are kept in the audit log, without the note.
4. On the **Map**, the **Backups** layer adds the counts to each server and the list to the server panel.

If the scan could not read everything (volumes, or a container that disappeared), the panel says so and never shows
"everything is backed up". The endpoints are in [the design](coverage-and-restore-check.md#a4-coverage-view).

## Static nginx websites

Select the detected domain to include its website directory and nginx virtual-host file. Confirm that deployments will not change the files during capture. nginx keeps serving visitors; no containers or daemons are stopped and no maintenance proxy is needed. Capture checks file contents, paths, modes and ownership against the source and its copied archive. Links, special files and roots outside detected static sites are rejected. Entries named `.ssh` or `.gnupg` are never copied; the job result and the readiness check name them. Other hidden files, such as `.htaccess` and `.well-known`, are copied.

Encrypted storage, schedules, retention, ZIP downloads and restore jobs work through the existing pipeline. Static public HTTP probes are informational because a CDN can reject the source server while its files remain readable. A failed probe is reported explicitly; file/configuration and storage checks remain required. A static restore extracts into a new private directory and verifies its file digest. It leaves the live document root and nginx unchanged. Review the restored files before an explicit cutover. TLS keys, DNS, external services and dynamic PHP applications are not included in this static adapter.

Linux verification on 2026-10-02 covered real encrypted Docker and native static backup/restore in isolated fixtures. App-specific operational findings are retained privately rather than in source control. Readiness remains separate from actual recovery validation.
