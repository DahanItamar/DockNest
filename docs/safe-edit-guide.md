# Safe Edit

Safe Edit changes an app from DockNest instead of over SSH: its Compose file, environment values, published ports or
image tag. Saving takes a backup first, applies the change behind the maintenance page and checks that the app comes
up. When it does not, DockNest puts the previous version back by itself.

Safe Edit is tested by the Linux Docker integration (`safe-edit` scenario), which every release commit passes (see [AGENTS.md](../AGENTS.md)). The
design and its security rules are in [safe-edit.md](safe-edit.md).

## Who can use it

- **Administrators** open Safe Edit, review and save changes. Opening the editor and saving each ask you to verify
  your own authenticator again if you have not done so in the last 5 minutes, because Compose files can hold secrets.
- **Operators** see the history and the progress of a change, read-only.

Static sites have no containers, so they have nothing to edit.

## What you can change

| Tab | Compose apps | Single-container apps |
|---|---|---|
| Compose | The app's own Compose files, as text. | Not available. |
| Environment | Keys of the environment files the app uses. | The container's environment. |
| Ports | Published ports per service. | Published ports. |
| Image | The image tag per service. | The image tag. |

Ports and Image make the same text change you could make in Compose, and the review shows it. When DockNest cannot
find the one line to change (an anchor, a `${VARIABLE}`, `extends`, or several files that set it), the tab says
**Edit this in Compose**. When the image comes from a variable such as `image: shop:${TAG}`, change `TAG` in
Environment.

Environment values are write-only. A key shows **Saved**; **Replace** takes a new value. DockNest never shows, stores
or logs a value: it goes from your browser to the server over SSH and is written there with mode 0600 and the
file's original owner.

**Remove** (the bin icon) deletes a variable from the environment file; the row shows **Will be removed** until you
press **Keep**. Review shows the key as a removed line and warns that the variable is deleted (restoring the backup
brings it back). When several services use it, the warning names them. DockNest refuses to remove a variable the
Compose file needs and gives no default for (`${NAME}` or `${NAME:?...}`); edit the file first. The value is never
sent to the browser or logged.

Not possible with Safe Edit: building images, editing Dockerfiles, nginx, certificates, DNS or data folders, removing
a service or renaming the project ("Remove it by hand"). Adding a service is allowed.

## What happens when you save

1. **Review.** DockNest checks the change on the server first and shows the differences. Environment values appear as
   `(changed)`. Review also says whether the data would be rolled back too, and warns when a new port is reachable
   from the internet, when a Compose file holds a password-like value inline ("Move secrets to Environment") and when
   the app has neither a health check nor a health URL (then only "running and stable" counts).
2. **Backup.** A normal, verified backup of the app.
3. **Prepare.** Copies of the current files and the current image IDs are kept on the server. A new image that
   is not on the server yet is pulled; one that is already there (built or loaded locally) is used as it is. A failed pull
   stops the change only when the image is still missing: "The new image could not be pulled. Nothing was changed."
   Each previous image is held by a stopped placeholder container (`docknest-edit-hold-…`, never started, outside
   the Compose project), so not even `docker image prune -a` can remove it before a rollback needs it. `docker
   container prune` and `docker system prune` do remove these placeholders (they are stopped containers); avoid them
   while a change runs. If they were removed and the old image is gone, a rollback fails closed: the change needs
   attention and the app stays behind the maintenance page. The app keeps running during the pull.
4. **Apply.** The maintenance page goes on, the files are written, and the services start with the new version.
5. **Check health.** Every service that ran before runs, is healthy where it has a health check, still runs after 60
   seconds, and the app's health URL (if set) answers. Time limit: 2 minutes; Advanced settings on Review sets it from 60 to 600 seconds. A long limit (over 5 minutes) and a limit shorter than copying the app's data would take both show a warning.
6. **Finish.** The maintenance page goes off.

You can cancel until Apply starts. After that, rollback is the undo.

## Undo a change

After a change that replaced the Compose file, **Undo change** on the finished edit puts the file back as it was. It
is its own change: a backup first, the same checks as a normal replace, the maintenance page, a health check and an
automatic rollback, and it appears in the history. Only the newest applied change of an app can be undone, and only
while the Compose file on the server is still exactly what that change wrote. If a newer change was made, the button
is off ("Undo that one first"); if the file was edited outside DockNest, the undo is refused so nothing you wrote by hand
is overwritten. Undo restores the Compose file only: environment values that the change set stay, and data is not
rewound (when the change updated an image, the undo takes its own data safety copy like any image change). Changes
made before this feature, changes that did not end applied, and changes whose files are too large to keep a copy of (Review warns) cannot be undone. An undo is also refused when it would put back a reference to a variable that is no longer set in the environment file.

## When the change does not come up

DockNest rolls back by itself: the original files come back byte for byte, the services start again with the
previous image IDs (never pulled again), and the health check runs again. When the image changed, the data comes back
too, in place (see "The data safety copy" below). The change is shown as **Rolled back** with the reason,
for example "The app did not become healthy in 2 minutes", and the **Change undone** alert is sent.

A change **needs attention** (alert: **Change needs you**) when DockNest cannot finish it by itself. The alert and the
Safe Edit window say which of these happened:

- The previous version could not be put back, or it was put back but is not healthy or could not be checked. The app
  stays behind the maintenance page.
- The change, or the previous version, passed its health check, but the maintenance page could not be turned off
  afterwards. The app or the server may have stopped answering, so check both.
- The change was not made, but DockNest could not finish cleaning up. The app may be stopped.
- DockNest could not check whether the change was written, or whether it is healthy.

Choose:

- **Try again** repeats the step that failed: turning the page off and cleaning up, checking what was written, or the
  rollback. After a health check that could not finish, it puts the previous version back.
- **Restore backup** restores the backup taken before the change through DockNest's normal restore, as a separate
  copy next to the app (it does not overwrite the live app). Once that restore has succeeded, DockNest removes the
  change's journal, data safety copy and placeholder containers. The maintenance page stays on until you have checked
  the app and turned it off.

While a change runs or needs attention, the app's manual backups, restores, moves and maintenance actions are refused,
and scheduled backups are skipped until it ends.

## The data safety copy

A new image version often changes its data on first start (database migrations). So when a change gives a service a
new image, DockNest also keeps the data:

- Just before writing the change, after the maintenance page is on, the app's services stop and DockNest copies the
  app's data on the server into its journal folder (`/var/lib/docknest/edits/<id>/data`): every named volume of the
  local driver and every data folder the app binds, keeping owners, permissions, extended attributes and symbolic links
  (links are copied as links, never followed). Compose and configuration files are not part of it; they come back from
  the file journal. Folders the app leaves out of its backups are not copied, and an undo does not clear them. This
  includes every folder set to **External storage** or **Temporary data** under **Folders** in the app settings. What
  happens when the new version moves such a folder is described below.
- The copy needs free disk space of at least 1.2 times the data size. With less, the change stops before anything is
  written: "Not enough free disk space for the safety copy." Review shows the size of the data.
- On rollback the services stop, each data folder gets exactly the copied contents back (files added since are
  removed), and the previous version starts.
- The copy is deleted after a change that comes up and after a rollback that works. If the rollback fails, the copy is
  kept and the change says "A safety copy of the data is kept on the server."
- When other storage is mounted inside a data folder (a network share, a second disk), an image change is refused and
  the message names the folder. Open the app settings, go to **Folders** and choose **External storage** or **Temporary
  data** for it, then try again. Some folders cannot be left out there: a folder a database uses, or storage that no
  container mounts by itself, or a folder that also holds local files. Then the message names the mounted storage and says
  to unmount it, or to move its data to a local disk. When a container that is not selected in the app uses the storage, add
  that container to the app first, then choose under **Folders**. A single file on other storage does not stop a change. When
  such storage is found at a rollback, DockNest checks every data folder first and stops before it touches the app. Unmount
  the storage, then press Try again.
- With the copy DockNest records on which storage each data folder is. When another disk is mounted over a data folder at a
  rollback, or the disk that holds it is missing, the rollback stops before it touches the app. Unmount the other disk, or
  mount the missing one, then press Try again. A restart of the server between the change and the rollback does not matter.
  Two rare cases cannot be told apart: a cloned disk with the same UUID, and another XFS disk at the same mount point when
  the server gives no UUID for it (no `/dev/disk/by-uuid`, for example when DockNest works through its own container on a
  NAS). Do not swap the data disk for such a disk between a change and its rollback.
- DockNest asks the network storage and the left-out folders of the app if they answer, before a review, before it stops the
  app and once more after the safety copy. When one does not answer within 30 seconds, the change stops with nothing changed
  and the message names the folder. The editor itself still opens. An undo asks too, but only the storage that the app used
  before the change and that a container needs to start again, and waits for **Try again**. If the storage goes silent after
  the app was stopped, DockNest does not start the app on it: the change names the storage, DockNest tries again by itself
  every two minutes for about half an hour, and then the change needs your attention.
- When the silent storage never returns, unmount it on the server (`umount -l <mount point>` when a plain unmount hangs),
  then press **Try again**. For an undo the message names the mount point. On a NAS it can name the folder of the app
  instead; `findmnt` lists the mount points. The folder that the app uses must still exist afterwards: when it lies deeper in
  the storage, for example `/nas/films` on `/nas`, create an empty folder there with the same owner and permissions as before,
  or the app may not be able to write to it. Files that the app writes to it stay on the local disk, and are hidden once the
  storage is mounted again. When systemd mounts the storage on demand, stop its automount unit first (`systemctl stop
  <name>.automount`), because the next access can mount the share again.
- When a left-out folder does not exist any more because its storage is gone, or it is missing on a network share, an undo
  puts the data back, but does not start the app, and names the folder. Connect the storage or create an empty folder there
  (same owner and permissions as before), then press Try again. A left-out folder on a local disk that the
  new version deleted does not stop the undo.
- When a left-out folder lies deeper in the data, for example `data/library/films`, and `library` was a file or a link when
  the copy was made but is a folder now, the undo stops before anything is cleared. Move `library` to another place on the
  server (unmount storage inside it first), then press Try again.
- The undo stops in the same way when the new version put a link in the place of a left-out folder and the link leads to data
  that was copied: the message names the folder that the link leads to. Move that folder away, then press Try again. The copy
  is put in its place. This can also happen to a change made with DockNest 3.0.12 or older and undone after the update, when
  the left-out folder was already behind a link.
- When the new version renamed a left-out folder on a local disk, or moved it inside the data folders of the app, the undo
  finds it by the number that the disk gives every folder, and keeps it where it is now. It does not move it back: the **Roll
  back** step names the old and the new place, so you can move it back if the app needs it. DockNest searches only when the
  folder is not in its place, for up to 4 minutes, and does not follow links or enter other storage. When the folder is not
  there any more, the undo goes on.
- When DockNest cannot search all the data in that time, or cannot open a folder, the undo stops before anything is cleared and
  names the left-out folder. Move it back to its place, then press Try again. When it does not exist any more, first move
  large folders that the new version made out of the data folders. Where folders have no lasting number (an overlay file
  system), DockNest does not search: the undo stops when the left-out folder is missing. Move it back, or create an empty
  folder there when it was deleted. A new folder in the old place is taken for the left-out folder there, so when the new
  version moved the old one, the undo removes it as new data.
- Some cases cannot be recognised. When the new version copied the files of a left-out folder to another place and deleted the
  folder, or moved single files out of it, the undo treats them as new data and removes them, unless a relative
  link in the old place leads to them. A move from one mounted folder of a container to another is always such a copy. The
  same is true for a single left-out file that was moved.
- Data on a volume of another driver (for example NFS), or on a volume with a device or type option, which Docker mounts only
  while a container uses it, cannot be copied, so an image change on such an app is refused.
  So is one whose data cannot all be read, or is too large to copy within the time limit (3 hours at a conservative
  20 MB/s, about 210 GB). Environment and port changes, and adding a new service, never take a copy.
  A volume in memory (`tmpfs`) is left out of the copy and does not stop a change.

## Refused changes

DockNest refuses a change with one plain reason when it would:

- change DockNest's own containers (update DockNest with its upgrade instead);

- add a privilege the app did not have: `privileged`, added capabilities beyond Docker's defaults, host network or
  namespaces, devices, `docker.sock`, `use_api_socket`, `gpus`, `runtime`, security options, a `docknest.*` or
  `com.docker.compose.*` label;
- mount a folder outside the app's own locations, a protected system path, or any path through a symlink;
- set an environment key starting with `COMPOSE_`, `DOCKER_` or `BUILDKIT_`, or a value with a line break;
- give a new image, command or environment to a service that already has host access ("Change it by hand");
- publish a port already in use on the server, or port 22 / the SSH port;
- remove a service;
- use YAML that cannot be checked safely as text: an escaped or complex (`?`) key, a top-level `<<` merge or flow
  mapping that the file did not already have, or any new `include`, `extends` or `file` key.
- add `&`, `*` or `!` at the start of a word (after a space, a bracket or a comma), anywhere in a Compose file,
  including inside quotes: in YAML these can start an anchor, an alias or a tag, which DockNest does not try to
  read. This also refuses a newly added shell `&&`, a `*` glob or a `!` after a space in a command; put such
  commands in a script the container runs, or edit the file by hand. Ones the file already has stay allowed.
- add characters outside plain ASCII to a Compose file (letters with accents, other scripts, emoji, invisible
  characters): "The change adds characters that cannot be checked safely." Characters the file already has may stay.
  Environment values typed in the Environment tab are not Compose text and may use any characters except line breaks,
  so non-ASCII passwords work there.
- bring in a service, volume, config or secret that the changed files do not list themselves (through an `include`
  or `extends`). Ones the app already gets this way stay allowed.

DockNest reads every change in an isolated view of the server that shows only the app's own files, with no network
and no Docker access. If the app's Compose files need a file from somewhere else (for example an `include` from a
shared folder), or the server cannot make the isolated view (no `unshare` command, Docker installed from Snap, or
DockNest running inside an unprivileged LXC container), the editor says DockNest "could not read this app's Compose
files in an isolated view" and you change the files by hand.

If a file was changed on the server after you opened it, Review says "This file changed on the server. Reload it."
If it changes while the backup runs, the change stops before anything is written: "The files changed during the
backup."

Docker Compose 2.24 or newer is needed on the server.

## Limits

10 changes per app per hour, Compose files up to 256 KB, up to 200 environment keys of up to 8 KB each. A review is
valid for 15 minutes, once.

## API

The administrator API (`GET /api/sites/:id/edit`, `POST /api/sites/:id/edit/review`, `POST /api/sites/:id/edit/apply`,
`GET /api/site-edits/:id`, `GET /api/sites/:id/edits`, and the cancel, retry and restore-backup actions) is described
in [safe-edit.md](safe-edit.md).
