# Moving an app to another server

Administrators move apps from the Map page (operators see the map read-only). Real moves count as validated
only when the two-host Linux Docker integration test (`scripts/integration-move.js`, CI job `linux-integration`)
passes (see AGENTS.md).

## If a server is missing a tool

When a check says a server needs nginx, Docker, Compose or Certbot and DockNest can install it, the **Ready to move** sheet offers **Install nginx** (or the tool's name) and **Show command**. Install asks you to confirm it is you (the same check as a move), shows each step, and **Check again** re-runs the check. **Show command** shows the exact command so you can run it yourself. All these sheets are the same size with their buttons in the same place. The server's details panel on the Map lists the same tools.

## The short version

1. On the Map page, drag the end of an app's line off its server and drop it on another server (with the keyboard: focus the app, press Enter, **Move to…**; on a phone: **Details**, then **Move to…**, or **Move to…** in the list). While an app is not connected, **Save changes** stays off ("Connect every app to a server to save"); **Cancel** puts the line back.
2. Press **Save changes**. DockNest checks both servers and shows **Ready to move** with how long the move takes,
   how long the app is offline and how long you can undo, or the one reason it cannot move yet.
   **Advanced settings** holds the details; most people never need them.
3. Press **Move**. DockNest copies the app, tests the copy, switches over and tells you when it is done.
   You can press **Cancel** until the switch.

Your app stays online on the old server while the copy is made and tested. It goes offline only for the final
copy, behind a maintenance page.

## What happens during a move

| Step | What DockNest does | What you see |
|---|---|---|
| Check | Checks disk space, ports, Docker, Compose, processor type, nginx, folders and DNS on both servers. | The ready sentence, or the reason it cannot move. |
| Backup | Takes a fresh verified backup. A move never deletes a backup. | "Backing up" |
| Copy and test | Restores the copy on the new server, reachable only from that server, and tests it. | "Testing the copy" |
| Wait for you (manual DNS only) | Waits until you press **Switch now**, so you choose when the short downtime happens. | "Ready to switch" |
| Final copy | Shows the maintenance page on the old server, stops the old app, takes a final backup and starts it on the new server. | "Final copy" |
| Switch | Changes the DNS record for you (Cloudflare) or shows you the exact record to change. | The DNS record, with a copy button |
| Done | Confirms the domain points at the new server, sets up the certificate if a certificate tool is installed. | "Done" |

The old copy is kept, stopped, for 7 days, so you can **Switch back**. After 7 days DockNest asks whether to remove
it. It never deletes your data by itself.

## Cancel and switch back

- An app whose maintenance page a person turned on cannot be moved or switched back: turn maintenance off first. A switch
  back is still possible when the new server is known to be unreachable.
- **Cancel** is offered until the switch starts. Cancelling undoes everything the move created on the new server and,
  if the old app was already stopped, starts it again.
- After the switch, **Cancel** is replaced by **Switch back** (within the 7 days). Switching back shows the
  maintenance page on the new server, stops the new copy (kept, with restart off), starts the old copy with its
  original restart settings, points DNS back (automatically with Cloudflare, otherwise DockNest shows the record to
  change) and moves the app record back. Data written on the new server after the switch is not copied back. DockNest
  first checks that it can reach the old server; if not, it changes nothing and the new copy keeps running. If the new
  server cannot be reached, DockNest asks for the app name first: it then starts the old app without stopping the copy,
  which may still run there, and names what is left. One typed name allows one start; after a failed start it asks again, and Try again is offered only
  where it can work without the name. A copy that is missing does not use up the name, but once the old server answers again nothing starts on it.
- After 7 days DockNest asks **Remove old copy?**. It never removes anything by itself. Removing deletes the stopped
  old containers; their data folders and volumes stay unless you tick **Also delete the old data** (data still used by
  another container is always kept). You type the app name to confirm. DockNest also keeps a folder or volume when it is
  on network storage, when other storage is mounted on it or inside it (a network share, a second disk, a bind mount), or
  when it holds data that the backup left out or an SSH or GPG key folder, because that data was never moved. The move
  then names what stays. When the old containers were already gone, DockNest may not know which data belonged to the app;
  it then says so, and you check the old server by hand.
- If a step takes much longer than it should, DockNest stops it on the server, confirms it stopped, and shows **Try
  again** (and **Undo** before the switch). Until the server confirms, nothing else runs for that move.
- Once the DNS switch has started, DockNest never undoes the move by itself: visitors may already be writing to the
  new copy. For an app without a domain, the switch is the moment its copy runs on the new server. If a later step fails (certificate, finish, a lost connection), the move shows the reason with **Try
  again** or **Switch back**, and keeps the new copy and its data. If finishing fails because the old server is gone,
  **Finish without the old server** (type the app name) completes the move without stopping the old copy; the move
  then warns that the old copy may start again and offers **Disable old copy** for when that server is back. If it never
  comes back, **Forget the old copy** (type the app name) ends the wait: it deletes nothing, names the containers and
  folders that may be left there, and frees the app and both servers.
- If the new server is gone for good while DockNest still has to remove the copy there, **Finish without the new server**
  (type the app name) ends the move. See below.
- While DockNest waits for DNS, **Cancel and go back** (the same Switch back action) stops the new copy and starts the
  old app again. After 48 hours of waiting the move asks you to check the record. When the domain is behind
  Cloudflare's proxy (orange cloud), public DNS never shows your server; DockNest says so and lets you confirm the
  change yourself (**I changed it**).
- Before rolling DockNest back to a release without moves (2.5.0 or older), finish or cancel every move. Older
  releases ignore move jobs (they use their own job statuses), but they cannot continue or undo a move.

## Which server a move holds, and when

- Until the final copy, a move holds a server only while one of its steps runs there. Other apps keep backing up.
- The final copy is a job on both servers: it starts, and stops the app, only when both are free. From then until the
  copy is live on the new server (after the DNS switch with Cloudflare) or the old app runs again, no other app starts
  work on either server. Switching back holds both the same way, from stopping the new copy until the old app runs.
- If the move needs your decision while its app is stopped, only the old server stays held, so no other backup gets in
  front of the restart. This hold ends when the app runs again, or after 6 hours without a decision.
- The hold is read from the move itself, so it survives a restart of DockNest. Restarts by self-heal of other apps still
  run.
- A step's time limit counts from the moment its job starts. A step that could not start for more than 6 hours (30
  minutes once the app is stopped) is withdrawn and the move ends or is undone. A step whose servers are free is never
  withdrawn. If the new server cannot be reached while the copy starts, DockNest gives up after 30 minutes.

## What Undo does, and when two copies can run

1. If the live copy was never started, the old app starts at once. The new server is not needed for that.
2. If the copy ran or may have run, DockNest first stops it on the new server and turns its restart off. This does not
   wait for other jobs there. Only containers of this move are stopped. Then the old app starts, and then the copy is
   removed when the new server is free.
3. If the stop is not confirmed (the new server does not answer), DockNest does not start the old app by itself. The
   move needs your attention: **Try again** repeats the stop, **Undo** starts the old app anyway after you type the app
   name.

**Undo without a confirmed stop can leave two copies running:** the old app, and the copy on the new server if that
server is still on or starts again. Until DockNest removes the copy, both may send mail, run scheduled jobs or call
other services. If you can, turn the new server off or stop the copy there first. DockNest checks every minute and
removes the copy as soon as that server answers.

**If the new server never comes back,** open the move and choose **Finish without the new server**. DockNest offers it only
while the old app runs on the old server and only the removal of the copy is left. It checks once more that the new
server is gone, ends the move and frees the app and both servers for other work. It deletes nothing. A copy may still
exist on that server and may start again when the server returns; you then have to remove it by hand. The dialog names the
containers and folders DockNest copied there, and the Audit page keeps those names. The same choice is there when the
server was installed again and shows a different host key. DockNest never accepts the new key by itself and runs nothing
on that server.

**If the old server is gone while the move needs it,** choose **Finish without the old server** and type the app name. It is
offered only after DockNest could not connect to that server (refused, timed out, unreachable, reset or name not found), and
refused while it answers. A server that answers but refuses the login, drops the connection or stays silent during sign-in, or
a stored key DockNest cannot read, is not gone:
open Servers and test the connection. The same rule holds for **Forget the old copy**. What it does depends on the moment:

- Finishing failed: the move completes on the new server and leaves the old copy as it is.
- The app is stopped and DockNest has to start it on the old server again: the choice is called **End move, app stays off**.
  The app then **does not run anywhere**. DockNest stops the copy on the new server and keeps it, because it may hold the
  newest data. It does not remove that copy later: the ended move names its containers, volumes and the full paths of its
  folders, and says whether its automatic restart is off and its maintenance page is on, so you can start or remove it there
  by hand. Or restore the newest backup to another server, or start the app by hand when the old server is back.
- A Switch back stopped halfway: DockNest starts the copy on the new server again and stays there.

If both servers are gone, the move waits until one of them answers.

Before a move is done, DockNest asks the new server whether the copy is still there. If it is not, the move stops and says
that the app does not run; **Try again** goes on when the copy is back, and **Switch back** starts the app on the old server
again. The copy counts as missing only when a container that ran in it does not exist under its name any more. A copy you started
again with `docker compose up -d`, or a finished setup container that was cleaned up, does not count, and neither does a check
that gets no answer.

DockNest stops a copy only when it knows the containers are the app's: they carry the label of the move, or they belong to the
app's Compose project and its folder on that server. If another container with a recorded name, of a project with the same name,
created from the app's own Compose file, or using the copied folders or volumes runs there, DockNest does not touch it, does not
start the old app and names the container. Another app with its own Compose file in the same folder does not matter. A copy that was created again is stopped but never removed by DockNest; remove it
there by hand. While a container that may be such a copy, or any container that mounts data the undo would delete, exists, even a
stopped one, undoing the move removes nothing.

Going live replaces the test copy, so the same containers would stop it. The check before the move names any container that
already uses a folder of the app on the new server, or that DockNest cannot read. DockNest repeats the check right before the
final copy, while the app still runs: if it finds one, the app keeps running on the old server, and
the undo removes the test copy once that container is off the data.

Stopping the copy turns its maintenance page on. The next move of the app to that server turns that page off before it goes
live, but only when the flag is exactly the one DockNest left. Any other flag is found by the check before the move, which names
the file to delete. Static sites do not read the flag.

Starting the old app needs only the old server. An unrelated problem there (a restore to review, a restore test, an
unfinished launch) does not stop it. A running job, a server cleanup, or a job of the same app on that server that needs
**Review recovery** does, and the move says so.

## When a move is refused

DockNest refuses a move rather than risk breaking an app. It tells you the reason in one sentence, for example:

- "Not enough space on new-srv: needs about 7 GB, has 5 GB free."
- "new-srv needs nginx. Install it, then try again."
- "new-srv already has a folder /srv/shop/data. DockNest never overwrites folders."
- "Container filebrowser on new-srv uses the folder /srv/shop/data of Shop. Stop it and move it off that folder, then check again."
- "Shop keeps data on external storage that a move cannot connect: /mnt/media. Connect the storage to new-srv and move this app by hand."
- "Shop leaves out data that it needs for a restore: /srv/shop/data/films. A move cannot copy or connect it. Copy it to new-srv yourself and move this app by hand."
- "The temporary folder /mnt/cache of Shop is on other storage (nfs4), not on a disk DockNest can copy, so a move cannot make it on new-srv. Move this app by hand."

Fix the reason, then press **Save changes** again to re-check.

Folders marked as Temporary data on a local disk do not stop a move. They start empty on the new server, and the check says which ones. A
temporary folder that holds a folder included in backups does stop it.

The new server can use another kind of disk (for example Btrfs instead of ext4). When the move goes live, DockNest confirms the Temporary
data choices for the disk of the new server, so backups go on there. If you undo the move, they go back to the old disk. A choice you
change in between stays as you set it.

### Owners, permissions and folders (read-only checks)

The preview also asks both servers three read-only questions (ids `owner-map`, `file-mode`, `target-filesystem`; see
docs/adr-3.0.0-keys-safe.md section 6):

- **Owners and groups** (warning): Docker uses remapped user IDs (userns-remap or rootless) on either server, so the owners a
  container sees can differ from the archive.
- **File permissions** (warning): files under the app's folders use setuid or setgid bits, ACLs or extended attributes that the
  new file system does not keep. The note names the first path, never file content.
- **Target folder** (block): the folder is on a read-only, noexec or nosuid mount, or a network file system that squashes root.

What a probe finds (the first two) is a warning the person must acknowledge: the review dialog shows **I checked these**, Move
stays off until it is ticked, and the server refuses to start without `ownershipChecked: true` (409 `OWNERSHIP_CHECK_REQUIRED`).
The preview carries `needsOwnershipCheck` and `requiresAcknowledgement` on those warnings. The target folder findings still block.

A probe that cannot run (an old helper, an unreadable mount table, a failed probe file) is never treated as fine: it blocks
with "DockNest could not check ... Update DockNest on both servers, then check again." No tick can override that block. The only thing a probe writes is one
empty file in a private folder (the staging folder, and on a network mount the nearest existing folder), removed straight after.

## Installing missing software on the new server (optional)

When a move is blocked because the new server has no nginx, Docker, Docker Compose 2 or certbot, DockNest can install
it for you. This is always optional and always asked: an administrator presses **Install**, confirms, and signs in
again (re-verification within 5 minutes). Next to it, **Show command** displays the exact line you could run yourself.

- Supported only on Debian and Ubuntu (apt) and on Fedora, Rocky Linux, AlmaLinux and RHEL (dnf), and only with the
  server's own distribution packages. DockNest never adds a package source, never downloads a script, never edits a
  configuration file and never removes anything.
- On other systems, and for software the system's own sources do not offer, the plain note stays and "Show command"
  shows the best known line (or none).
- If the server is busy with a backup, restore or move, or the software is already there, nothing is installed.
- Before offering Docker, DockNest reads the version the system's own sources offer. When an app has several
  containers and the offered Docker is older than 28, or its version cannot be read (2.12.1), `supported` is false and
  the check carries `install.reason`: "This server's packages offer Docker 26.1; this app needs 28 or newer. Install
  Docker from Docker's own repository instead." `command` is then a comment line pointing to Docker's official
  instructions (https://docs.docker.com/engine/install/); DockNest never runs a downloaded script.
- DockNest never installs over software from another source: if the binary exists, or the package manager lists any
  matching package (for example `docker-ce` or `containerd.io`), the answer is 409 `ALREADY_INSTALLED`. For Docker
  that reads "Docker is installed but not running. Start it, then check again." apt runs with `--no-remove`, so it
  can never remove a conflicting package.
- An install and a move never overlap on a server: starting a move answers 409 `INSTALL_RUNNING` while an install
  is queued or running on its source or target server, and a queued install waits while a move touches the server.

| Software | apt (Debian, Ubuntu) | dnf (Fedora) | dnf (Rocky, AlmaLinux, RHEL) |
| --- | --- | --- | --- |
| nginx | `nginx` | `nginx` | `nginx` |
| Docker | `docker.io` | `moby-engine` | not offered |
| Docker Compose 2 | `docker-compose-v2` (Ubuntu 22.04 and newer only) | not offered | not offered |
| certbot | `certbot python3-certbot-nginx` | `certbot python3-certbot-nginx` | not offered (needs EPEL) |

### Preflight field

Each check for these four tools that blocks a move (and the certificate note for certbot) carries
`install: { package: "nginx"|"docker"|"compose"|"certbot", command: string, supported: boolean }`.
`command` is the line a person would run (or a comment with Docker's documentation link), and `reason` (optional) says in
one sentence why `supported` is false for this app. For example
`sudo apt-get update && sudo apt-get install -y --no-install-recommends nginx`; it is empty when no distribution
package line is known. `supported` is true only for the combinations in the table. The field is absent when the
tool is present (including an old Docker Compose) or when the server's system could not be read.

### POST /api/servers/:id/install

Body `{ "package": "nginx" | "docker" | "compose" | "certbot", "siteId"?: "<uuid>" }` and nothing else (any other
field, including a command, answers 400). A move's install sends the app; its selected containers then decide the
Docker need exactly as in preflight (several containers need 28), and a missing app answers 404. The server panel
sends no app. Administrators only, CSRF token like every API write, and a re-verification within 5 minutes
(403 `REAUTH_REQUIRED`). DockNest re-reads the server first and answers 409 with a plain `error` and one of these
`code` values: `SERVER_BUSY` (a job, a move or another install uses the server), `SERVER_UNREACHABLE`,
`INSTALL_UNSUPPORTED`, `ALREADY_INSTALLED`. Success is `202 { "job": { "id": "..." } }`; the request is audited as
`server.install.requested`.

Poll `GET /api/jobs/:id` (same shape as other jobs): `type: "install"`, `status` `queued|running|completed|failed`,
`error` (one fixed sentence chosen from the helper's short failure code; unknown codes give a generic sentence; never command output or exception text), and
`details: { serverId, package, steps: [{ name, status }] }` with the four steps `Connected`, `Package list updated`,
`Installing <name>`, `Checking <name> works`, each `queued|running|done|failed`. Install runs are stored in their own
table (`server_installs`, schema v7) because a job normally belongs to an app; they do not appear in the app job
history. The worker runs an install only when no app job is running on that server. If DockNest stops during an
install the run is marked failed ("DockNest stopped while installing"); the package tool on the server finishes on
its own, so check the server, then save the move again to re-check.


## Advanced settings

Collapsed by default and pre-filled; most moves need no changes here.

- **Ports**: if a port is taken on the new server, the app listens on the next free port instead. The app's own
  settings stay the same; only the nginx route on the new server changes.
- **nginx**: DockNest writes one file of its own on the new server. Custom settings from the old server's nginx block
  are listed here because they are not copied.
- **Settings that name the old server**: values in `.env` files or container settings that point at the old server
  are listed (with passwords removed). Rewriting a value is off by default and only changes the new copy.
- **Downtime estimate**: how the estimate was calculated (last backup and restore times). If the final copy would
  keep the app offline for more than 30 minutes, the check turns amber and the move starts only after you press
  **Move anyway**.
- **Ask before switching** (off by default): the move pauses after the test so you choose when the downtime starts.
- **Test copy**: the copy runs your real app on a copy of your data, reachable only from the new server. Outgoing
  mail (ports 25, 465, 587) from the copy is rejected by rules DockNest adds to Docker's `DOCKER-USER` firewall
  chain (`iptables`, and `ip6tables` for IPv6 networks) for the networks of the copy only, before any copy container
  starts; the copy never joins Docker's shared default bridge. The rules are removed with the copy. Where that chain does not exist (Docker with
  `iptables: false`, rootless Docker, nftables-only hosts) the preview says so plainly and the copy could send email.
  Mail through an HTTP API (for example a mail service's REST API) is not blocked, and scheduled jobs and webhooks
  may run once. DockNest does not put the copy on a network without internet, because many apps fail to start
  without their external services, which would make the test meaningless.
- **DNS**: "I'll change DNS myself" (default) shows the record and waits until public DNS points at the new server.
  "Switch the domain for me" needs a Cloudflare API token (Settings): DockNest changes the A record (and an AAAA
  record when the new server has IPv6) after the copy passed its test, and changes it back on Undo or Switch back.
- **Certificate**: with a certbot account already on the new server, DockNest issues the certificate. Otherwise the
  move still finishes and shows the one command to run there (DockNest never installs certbot).

## How the engine keeps track (for contributors)

- Each move is a row in `site_moves`; each step has a journal row in `site_move_steps` (migration 6, additive).
  One unfinished move per app is enforced by a partial unique index.
- `src/moves/state.js` is the pure state machine: states, allowed transitions, step plan, journal records, cancel
  rules, rollback order and crash recovery. A step is journaled as running before its effect and as done after it;
  after a crash a running step is checked against the real servers and is either marked done, undone and re-run, or
  the move stops in `recovery_required` with a plain explanation. It is never silently forgotten.
- `src/moves/preflight.js` turns facts collected from both servers into checks, one verdict sentence and the
  Advanced details. The facts come from the read-only helper operation `move-facts` on both servers.
- Journal rows and stored preflight results never contain secret values. The journal refuses secret-looking data.
- `src/moves/engine.js` persists and drives moves. `tickMoves()` runs in every worker loop: steps that only touch
  the database (backup, final copy, the manual switch) run inline and wait for their backup job without holding a
  job; every step that touches a server runs as one short `site-move` job, and `claimJob` keeps both servers busy
  while it runs. A worker restart fails the interrupted `site-move` job and the move resumes from its journal: an
  unfinished deploy is checked with `deploy-status`, undone with `deploy-teardown` and run again.
- Helper operations (`remote/helper/move.py`): `move-facts` (read-only; env keys with masked values only),
  `deploy-restore` (test or live; journals every folder, volume, network, container, image, firewall rule and nginx
  file on the target before creating it; refuses anything that already exists), `deploy-teardown` (removes only what
  the journal lists and the `docknest.move=<id>` label confirms; refused once the move finished), `deploy-status`
  (with `checkContainers` it also lists the containers that ran in the live copy and do not exist by name any more, and fails when Docker does not answer),
  `move-test`, `move-stop-target` (stops only containers labelled with this move and `docknest.move.mode=live`, or every container of
  this move with `withTestCopy`, used when a move ends with the app off, and unlabelled ones of the Compose project DockNest
  created there; refuses while a container it cannot place runs, and succeeds only when none of the app's containers runs; the one
  locked move operation that does not wait for a server cleanup, because it removes nothing), `move-start-target` (starts
  that stopped copy again with its recorded restart settings and turns its maintenance page off), `move-resume-source` (also
  gives back the restart settings an unfinished `move-retire-source` turned off), `move-retire-source`,
  `move-finalize-target`, `move-certificate`. DockNest sends the helper with every call, so a server never runs an older
  one. Isolated restore
  shares its verify-and-unpack code and is pinned by a golden test (`remote/test_moves.py`).
- Compose apps (one project whose files are selected in the app) deploy with the app's own Compose files plus a
  generated override (`/var/lib/docknest/moves/<move>/compose.<test|live>.yaml`: snapshot image, `ports: !override`
  with the remapped host ports, restart `no` for the test copy, DockNest labels). The user's files are never edited.
  This needs Compose 2.24 or newer on the new server; otherwise, and for single containers, containers are recreated
  from their snapshot images with `docker create`. Since 2.16.5 the flags come from the run spec
  (`remote/helper/runspec.py`, shared with backups), which keeps the name, restart policy (with its retry count),
  networks and aliases, ports and `-P`, mounts, RAM folders, extra hosts, `--init`, the hostname, TTY and stdin, memory,
  memory reservation and swap, CPU limit, CPU shares and CPU set, pids limit, ulimits, the log driver and its options
  (`json-file`, `local` and `none` only), DNS servers, search domains and options, shm size, sysctls, extra groups and
  the stop timeout. A test copy never publishes on every interface: its `-P` ports go to loopback ports Docker picks.
  Nothing it used to drop may now stop the copy from starting on the new server: a CPU limit above its CPU count is
  capped to it and a CPU set naming CPUs it lacks is left out (both named as warnings in the move preview, from the
  new server's CPU count), and a sysctl its kernel does not have (`/proc/sys/<key>`) is left out and named in the
  deploy result. Settings neither path recreates (devices, GPUs, a custom runtime or cgroup parent, host or shared
  namespaces, volumes from other containers, the journald and other log drivers, block I/O and OOM settings) are
  named as warnings in the move preview, never as a new refusal; what the preflight refused before stays refused. A
  mount without a source or target blocks the move (the copy would lose its data). After a move, running
  `docker compose up` by hand without the override brings the original host port back.
- Paths: a move refuses to create anything under system folders (`/etc`, `/root`, `/usr`, `/boot`, `/bin`, `/sbin`,
  `/lib*`, `/proc`, `/sys`, `/dev`, `/run`, `/var/log`, `/var/spool`), Docker's storage, `.ssh` folders or protected
  files, with symlinks followed; only its own folders below `/var/lib/docknest` (moves, acme, maintenance) are allowed.
  Since 2.11.1, a path the backup names (data folders, configuration files, a static site) must also lie below an
  application location:
  - any non-standard, non-hidden top-level folder (`/opt`, `/srv`, `/mnt`, `/media`, `/data` ...);
  - `/var/www` or `/var/opt`;
  - `/var/lib/<app>`, except folders owned by the operating system, package managers, init, container runtimes or
    cloud-init (for example `cloud`, `docker`, `containerd`, `dpkg`, `apt`, `systemd`, `polkit-1`, `sudo`, `snapd`,
    `ucf`, `pam`, `NetworkManager`, `dhcp`, `lxcfs`, `private`);
  - a non-hidden folder inside a home folder other than `~/bin` (`/home/<user>/<folder>`; also `/var/home`,
    `/var/srv` and friends on image-based systems).

  A configuration file outside these locations (for example `/etc/cron.d/shop` or a systemd unit, added with the
  restore check's **Include in backup**) no longer blocks the move: the preview names it as a note ("Put back by hand:
  /etc/cron.d/shop"), the move leaves out exactly the files the preview named, and the backup's restore guide says
  where to copy each one. A move never writes into `/etc`. The Compose files of the site's project, files inside bind
  mounts and any file the preview did not name still block, as before.

  The path must not pass through a symbolic link on the new server. The one exception is image-based systems
  (Fedora CoreOS, Silverblue, IoT): a root-owned top-level `/home`, `/srv`, `/opt` or `/mnt` link whose target is
  `var/<name>` is accepted when `/var` and `/var/<name>` are not links themselves. Any other link on the way is
  refused. Below `/var/lib`, an application folder that holds an entry this move did not create is never written into. Anything else, such as `/tmp`, `/efi`,
  `/nix`, `~/.config` or `~/bin`, is refused, and the app is moved by hand.

  A bind mount of password files, sudo rules or SSH or GPG keys is not copied by backups, so a move refuses an app that
  has one. A bind of the Docker socket (`/var/run/docker.sock` or another engine socket) is not copied either. The
  test copy runs without it, and the move result says "Docker socket not attached in the test copy"; a Compose app's
  test copy is then created from the backup instead of its Compose files. The live copy mounts the new server's own
  socket again, from its Compose files (only on the service that had it) or from the mount recorded in the backup.
  Nothing is written at the socket path. The preview checks the new server first: a server without that socket, or
  a rootless socket under `/run/user/<uid>/` that does not belong to that user's own rootless engine, is refused with
  "Start the container engine on the new server, or move this app by hand." The deploy checks the socket again
  before it creates the containers. `.ssh` and `.gnupg` folders inside a copied bind mount are left out of backups (2.12.1), so the moved copy
  has none; the backup's warning names them. Restored files never keep setuid or setgid bits (2.12.1). A backup that
  names the host network or another container's network, or a relative or `..` configuration path, is refused. Other
  spellings (`//`, `./`, a trailing `/`) are normalised first. Settings are rewritten only in files the move placed.
  An image archive that names any image tag is refused before `docker load`, because DockNest backups save images by
  ID.
  The maintenance folder on the new server is always DockNest's own `/var/lib/docknest/maintenance/<site>`, never an
  existing web root; the move journals it when it creates it and removes it on Undo. The app record follows at the
  finish and goes back on Switch back.
- Compose: the merged configuration (`docker compose config`) is checked against allow-lists of known top-level and
  service settings; anything else (for example `sysctls`, `volumes_from`, `uts`, `cgroup`, `cgroup_parent`,
  privileged mode, host namespaces, devices, capabilities added beyond Docker's defaults, secrets or configs read from
  files, volumes with driver options, external networks or volumes, networks or mounts the backup does not hold, fixed
  addresses) is refused with the reason. A Compose project of the same name already on the new server is refused.
- Security settings (2.14.0): the copy keeps the app's read-only root, dropped capabilities, default capabilities added
  back, no-new-privileges, seccomp and AppArmor profiles. Compose `cap_add` is accepted when it adds only Docker's
  default capabilities (the same rule as every other copy), `cap_drop` is accepted, and `security_opt` is accepted for
  `no-new-privileges`, `seccomp` (`unconfined` or an absolute path to a profile on the new server), `apparmor` (loaded on
  the new server) and `label`. The preflight blocks when a setting cannot be kept or the new server lacks an AppArmor
  profile; each copy is inspected before it starts and refused if it is less protected than the original. Every
  Compose copy is inspected, so Compose files that add `unconfined` or `label=disable` the original lacks are refused.
  `systempaths=unconfined` and `writable-cgroups` are left out (the copy is stricter). Docker's host-wide defaults are
  not moved: when the app runs under Docker's default AppArmor profile and the new server has no AppArmor, the
  preflight notes it under Advanced settings. See
  [restore-tests.md](restore-tests.md#hardened-apps).
- Remove old copy with data deletes only read-write data folders and volumes of the old containers; never folders used
  by another container, served by nginx on that server or named in another DockNest app's settings (compared after
  following symlinks), never a home folder itself (`/home/<user>` or any user's home), and never system paths. What was kept is listed in the step result (`kept`, `keptVolumes`).
- Before anything is removed, DockNest asks each network or on-demand mount that the removal has to look at whether it answers. It waits up to
  30 seconds, so that a sleeping NAS can wake up, and never more than 2 minutes in total when storage mounts on demand in steps. When one
  does not answer, the step stops with "The storage at /mnt/media does not answer, so DockNest removed nothing. Connect
  it or unmount it, then try again." After a removal that stopped halfway it says that it did not remove anything more.
- The mount table of the server is read before the old containers are removed and again right before each deletion. A
  folder or volume stays when a mount is on it or inside it in either reading, when it is not on a local filesystem, when
  a part of it is also mounted somewhere else, when it holds or is inside a path of the backup exclusions, or when it holds an
  `.ssh` or `.gnupg` folder (never copied). A volume also stays when its driver is not `local` or its options name a
  device or type. When the table cannot be read, every folder and volume stays.
- The exclusions are the ones in the current settings, in the record of the old server and in the backups of the move
  together. When the final backup of the move, the one that runs on the new server, is gone or its list cannot be read,
  and the record of the old server has no list either (moves finished on 3.0.12 or earlier), all data stays
  (`leftOutUnknown`). The first backup only adds to the list when it can be read.
- The old server keeps a record of the volumes and folders of the old containers from the moment they are stopped. Without
  that record, and with the containers gone, the step result says `dataUnknown`. The folder of a static site is deleted
  only when the record, the backups and the current settings name the same folder.
- A removal that failed halfway continues with what is left and never deletes the same path twice. When it is tried again
  without **Also delete the old data**, the result lists what the first try deleted (`volumes`, `paths`), what stays
  (`kept`, `keptVolumes`) and what may be incomplete (`partlyDeleted`).
- Undo and Cancel remove nothing on the new server while other storage is mounted in the data of the copy: the move says
  where, and Try again works after it is unmounted.
- Move jobs use the statuses `move_queued` and `move_running`, so a release without moves never claims them.
- Step time limits come from `src/moves/state.js` (for example 60 minutes for a deploy, 5 for the test). A backup step
  past its limit fails and the move undoes itself; a server step past its limit sets `needs_attention` because its
  outcome is unknown, and the owner chooses Try again or Undo (`POST /api/moves/:id/resolve`). DockNest first checks for
  up to about two minutes whether both servers have stopped the step; a server that does not answer counts as not stopped.
- Once a move has entered `rolling_back` (`undoing` in its stored facts), Try again only continues the undo. The final
  backup is used for a live copy only while the old app was not started again after it.
- `tests/move-model.js` explores every step, undo and switch back against two simulated servers that keep the truth about
  what runs, with up to two faults (errors, lost connections, time limits, worker restarts, lost servers, refused logins,
  half-made copies) followed by every action the API offers. After the end it asks both servers whether the app runs where
  the move says. The `tests/move-model-*.test.js` files run parts of it side by side and print the shortest failing path;
  `SECOND_FAULT`, which is part of their names, says what the second fault leaves out. The `upgrade` files start from
  `tests/fixtures/moves-3.0.11.json`, unfinished moves saved by the real 3.0.11 engine. Change a move rule only together
  with it.
- The helper refuses `move-finalize-target` when it has no record of a live copy of that move, or a container that ran in that copy is gone.
- Only bridge networks move. After Switch back the stopped new copy stays on the new server; remove it by hand
  (`docker rm` of the containers labelled `docknest.move=<move id>`) before moving the app there again.
- Cloudflare (`src/moves/cloudflare.js`): the token is checked with read calls only (token verify, zone list, a DNS
  record read per zone), sealed with the master key, stored in settings, decrypted only for a call, and never
  returned, logged, audited or journaled. All calls go to `https://api.cloudflare.com` without redirects. Edit
  permission cannot be proven without writing, so a token without Zone.DNS:Edit fails at the switch; the move then
  needs attention. `switched_at` is set together with the journal, before the first change, so Undo is refused once a
  record may have changed.

## API for the UI (administrators only)

All routes need an administrator session and the usual CSRF header. Errors are `{ "error": "<one plain sentence>" }`
with an HTTP status, plus `code` where the UI must react (`REAUTH_REQUIRED`, `MOVE_ANYWAY_REQUIRED`,
`PREFLIGHT_CHANGED`, `SITE_MOVING`). Operators receive 403.

### POST /api/moves: preview ("Save changes")

Request: `{ "siteId": uuid, "targetServerId": uuid, "options"?: { "dnsMode": "manual", "envRewrite": ["KEY"], "askBeforeSwitch": false } }`.
`dnsMode: "cloudflare"` answers 400 until a Cloudflare token is saved, and when the token's zones do not cover the
domain. Response 201:

```json
{
  "id": "uuid of the draft move (null when the app is already on that server)",
  "siteId": "uuid", "targetServerId": "uuid",
  "ok": true,
  "mailBlocked": true,
  "verdict": "ready | ready-with-notes | blocked",
  "sentence": "Shop is ready to move to new-srv. It stays online while the copy is tested; expected downtime is about 40 seconds, then until your DNS change is live.",
  "needsMoveAnyway": false,
  "estimateSeconds": 190,
  "downtimeSeconds": 40,
  "downtimeText": "about 40 seconds, then until your DNS change is live",
  "undoDays": 7,
  "preflightHash": "64 hex characters; send it back to start",
  "blockers": ["one sentence per refusal"],
  "warnings": [{ "id": "port", "text": "Port 8082 is already used on new-srv. ...", "advanced": false, "requiresConfirmation": false }],
  "advanced": {
    "ports": [{ "from": 8082, "to": 8083, "containerPort": 80, "protocol": "tcp", "hostIp": "127.0.0.1", "changed": true }],
    "nginx": { "file": "/etc/nginx/conf.d/docknest-<siteId>.conf", "notCopied": ["client_max_body_size"] },
    "envKeys": [{ "key": "API_URL", "where": "container web", "kind": "host | ip", "masked": "http://203.0.113.7:9000", "rewrite": false }],
    "dns": { "mode": "manual", "record": { "type": "A", "name": "shop.example.com", "value": "198.51.100.9" }, "cloudflareAvailable": false },
    "deployMethod": "compose-override | docker-create | files",
    "tests": { "http": { "host": "shop.example.com", "path": "/" }, "mailBlocking": { "blocked": true, "method": "firewall | none", "text": "one plain sentence" }, "note": "..." },
    "checks": [{ "id": "disk", "status": "ok | info | warn | block", "title": "Disk space", "text": "..." }]
  }
}
```

A preview is stored as a draft move. It blocks no other work, a newer preview for the same app replaces it, and it
expires after an hour. `downtimeSeconds` and `estimateSeconds` are `null` until the app has a timed backup. To
change Advanced settings (for example `envRewrite`), post a new preview. `needsMoveAnyway` is decided by the server
(an estimated final copy over 30 minutes, the owner's rule); the UI shows the amber warning and sends
`moveAnyway: true` only after the owner presses **Move anyway**.

### POST /api/moves/:id/start ("Move")

Needs a re-verification within the last 5 minutes (403 `REAUTH_REQUIRED` otherwise). Request:
`{ "preflightHash": "<from the preview>", "moveAnyway"?: true, "ownershipChecked"?: true }`. The server re-runs every check; if anything changed
it answers 409 `PREFLIGHT_CHANGED` with the fresh preview in `preview`. Long downtime without `moveAnyway` answers
409 `MOVE_ANYWAY_REQUIRED`; owner or permission findings without `ownershipChecked` answer 409 `OWNERSHIP_CHECK_REQUIRED`. Success: 202 with the move (same shape as GET).

### GET /api/moves/:id (poll every few seconds)

```json
{
  "id": "uuid", "siteId": "uuid", "siteName": "Shop", "sourceServerId": "uuid", "sourceName": "old-srv", "targetServerId": "uuid", "targetName": "new-srv",
  "state": "draft | queued | running | waiting_switch | waiting_dns | cancelling | rolling_back | needs_attention | done | switching_back | switched_back | cleaned | rolled_back | cancelled | failed",
  "dnsMode": "manual | cloudflare", "mailBlocked": true,
  "actions": { "cancel": true, "switchBack": false, "dnsProxied": false, "disableOldCopy": false, "forgetOldCopy": false, "removeOldCopy": false, "askRemoveOldCopy": false, "resolve": ["retry", "undo", "finish-without-old-server"], "undoNeedsName": false },
  "removalWaits": false, "copyOnTarget": null, "withoutOldServer": "finish | leave-stopped | keep-new | null", "appStopped": false, "oldCopy": null, "oldCopyForgotten": false,
  "engineState": "the state.js state, for diagnostics",
  "waitingFor": "owner-switch | dns | null",
  "statusLine": "One plain sentence for the progress screen.",
  "progress": 45,
  "cancelable": true, "cancelLabel": "Cancel | Cancelling...",
  "dns": { "type": "A", "name": "shop.example.com", "value": "198.51.100.9" },
  "downtimeText": "about 40 seconds, then until your DNS change is live",
  "error": null,
  "steps": [{ "step": "deploy_test", "label": "Copy to the new server", "state": "pending | running | done | failed | skipped | undone | undo_failed", "startedAt": null, "finishedAt": null, "result": {} }],
  "createdAt": "ISO", "updatedAt": "ISO", "switchedAt": null, "retainUntil": null, "finishedAt": null
}
```

`progress` is a whole percentage of finished steps. `dns` is the record to show with a copy button (null for an app
without a domain). In `waiting_dns` DockNest checks public DNS every 15 seconds (every minute after five minutes)
and finishes by itself. `removalWaits` is true while an undone move waits for the new server to answer so it can remove
the copy. `done` covers the 7 days the old copy is kept; `retainUntil` says until when.

### GET /api/moves

`{ "moves": [ ...same shape as GET /api/moves/:id ] }`: every started move that is not finished, plus completed moves
still keeping their old copy. Drafts are not listed.

### POST /api/moves/:id/cancel

No body; needs a recent re-verification. Allowed until the switch starts (`cancelable`). A draft or a queued move ends at once (`cancelled`);
otherwise the move undoes what it created (`cancelling`) and ends `cancelled`. After the switch: 409 with the reason.

### POST /api/moves/:id/continue

Needs a recent re-verification. `{ "gate": "owner-switch" }` is **Switch now** when Ask before switching is on;
`{ "gate": "dns" }` is **Check DNS now** and answers 409 with the reason while DNS still points elsewhere. When the
domain is behind Cloudflare's proxy the 409 has `code: "DNS_PROXIED"` and `actions.dnsProxied` is true; the owner then
confirms with `{ "gate": "dns", "confirmed": true }` (**I changed it**).

### POST /api/moves/:id/switch-back

`{ "confirmation"?: "<site name>" }`; needs a recent re-verification. Allowed while `actions.switchBack` is true: a finished move whose old copy
was not removed, a move waiting for DNS (**Cancel and go back**), or a move that needs attention after the switch. 202 with the move (`switching_back`, then `switched_back`). With manual DNS, `dns` then holds the
record pointing back at the old server. Answers 409 and changes nothing when the old server cannot be reached. When the
new server cannot be reached the answer is 409 with `code: "SWITCH_BACK_NEEDS_NAME"` until the app name is sent.

### POST /api/moves/:id/disable-old-copy

No body; needs a recent re-verification. Allowed while `actions.disableOldCopy` is true (a move finished without the
old server): stops the old copy and turns its restart off. 202 with the move.

### POST /api/moves/:id/forget-old-copy

`{ "confirmation": "<site name>" }`; needs a recent re-verification. Allowed while `actions.forgetOldCopy` is true: a
finished move whose old server could not be reached. `oldCopy` then holds the container and folder names that may be left
there. Ends the move as `cleaned` with `oldCopyForgotten: true` and deletes nothing. 409 when the old server answers.

### POST /api/moves/:id/remove-old-copy

`{ "confirmation": "<site name>", "deleteData": false }`; needs a recent re-verification. Allowed while
`actions.removeOldCopy` is true; `actions.askRemoveOldCopy` turns true after the 7 days, when the UI asks
**Remove old copy?**. 202 with the move; it ends `cleaned`. A wrong name answers 409.

### POST /api/moves/:id/resolve

`{ "action": "retry" | "undo" | "finish-without-old-server" | "finish-without-new-server", "confirmation"?: "<site name>" }`
for a move in `needs_attention`; needs a recent re-verification. `actions.resolve` lists what is allowed (no Undo after the switch;
`finish-without-old-server` only after the old server could not be reached, with the app name; `withoutOldServer` says what
it does, see above: `finish`, `keep-new` or `leave-stopped`; it answers 409 while that server answers, also when it refuses
the login). While `actions.undoNeedsName` is true the
copy may still be running, and `undo` needs the app name too; without it the answer is 409 with
`code: "UNDO_NEEDS_NAME"`. Answers 409 while a step of the move is still running on a server it needs, or that server
cannot be reached. `undo` and `retry` need only the servers of the step they start with. When only the removal of the copy is left, `retry` and `undo` are
accepted while the new server is gone; the move then waits for it.

`finish-without-new-server` is for a move whose `removalWaits` is true (`cancelling` or `rolling_back`), also when the new server shows a different host key, and needs the app
name. `copyOnTarget` then holds `{ "containers": ["shop-web"], "folders": ["shop"] }`: names only, for the person who
removes the copy. The move ends `rolled_back`, or `cancelled` when it was cancelled. 409 when the new server answers or a
step of the move is queued or running.

### Step results the UI shows

`steps[].result` may hold `error`, `status`, `skipped`, `mailBlocked`, `ports`, `http`, `record`, `lastCheck` and
`lastCheckAt` (DNS wait), and for the certificate step `reason` (`no-certbot`, `no-account`, `certbot-failed`) with
`command`: the exact line to run on the new server.

### Cloudflare token: GET/PUT/DELETE /api/settings/cloudflare-dns

Administrators only; PUT and DELETE need a recent re-verification. GET answers
`{ "configured": true, "zones": ["example.com"], "savedAt": "ISO" }` and never the token. PUT `{ "token": "..." }`
checks the token with read calls and answers the same shape, or 400 with Cloudflare's reason. DELETE removes it.
