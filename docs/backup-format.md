# Backup format v1 and v2

The payload file is DBM1 (4 ASCII bytes), a 12-byte random nonce, AES-256-GCM ciphertext, and the 16-byte authentication tag. The 16-byte header is authenticated as AAD. The encryption key is the 32-byte master key. SHA256 covers the entire encrypted file. Preserve the master key separately from the metadata database and payloads.

Plaintext is a gzip tar containing manifest.json, images.tar, and mount-I-J.tar files. The private manifest includes full Docker inspect configuration and snapshot image IDs; it contains secrets and must remain encrypted. Public database metadata excludes environment values and host source paths. Each mount archive preserves numerical UID/GID, modes, links, GNU tar ACLs and extended attributes. Committed snapshot images capture writable layers; images.tar includes both exact original image IDs/digests and committed snapshots. Mount archives capture attached data separately. Explicit Compose/config files and restore-guide.md are included. Since 3.0.0 a database that took an [online dump](online-dumps.md) adds database-I.tar and its data folder's mount archive holds only the empty folder.

The source stops only containers previously running, verifies clean zero exit codes, copies mounts without hard links, commits writable layers, restarts and checks health, disables maintenance, then saves images and compresses. A detached local watchdog terminates the helper process group at its deadline before recovery, starts previously running containers, and clears maintenance only after health succeeds. Review recovery.json after a disconnect. Staging and snapshot images are retained after failures; disk use requires operator review. Watchdog does not survive source-host reboot: arrange a boot recovery service before production use.

Single-container new-copy restore uses network none, fresh mount directories and no restart policy. Grouped restores on Docker 28+ create fresh internal bridge networks with isolated gateway mode, preserving original network membership and service DNS aliases. They publish no ports, disable external DNS forwarding and use a separate project identity. Identical shared mount sources remain shared; originally stopped services remain stopped. Captured images are loaded without registry pulls and running services are checked through Docker health. Console access is returned; production routing is a separate administrator action.

Static IP assignments, shared container network namespaces, overlapping mount paths, custom mappings, device files, escaping links and host privileges require reviewed adapters. Safe internal symlinks and hardlinks are preserved. Replacement has additional safety-backup and rollback requirements and remains blocked. Actual isolated Linux backup/restore and recovery evidence is recorded in [acceptance](acceptance.md).

Offline recovery must first authenticate the whole ciphertext to a private temporary file. Never pipe unauthenticated decrypted bytes into an extractor. Check paths, reject absolute/traversal names and links escaping destination, inspect configuration, load images, recreate isolated networks and new mount destinations, and create containers without privileged access or host namespaces. Original inspect settings contain credentials and must be handled as secrets. Do not reuse production ports, restart policies or external connections. A checksum verifies transport integrity; it does not prove a working restored application.

Shutdown profiles: generic requires cleanShutdownConfirmed; PostgreSQL/MySQL require matching image identification and clean database shutdown log markers plus zero container exit codes. Manifest contains evidence booleans, never raw logs.

Current capture blockers: Compose apps without explicit project files and dependency confirmation; privileged/device-backed containers; unreviewed tmpfs and system mounts; shared writable mounts with outside running containers (an outside container whose mount is read-only, whose mount lies entirely inside a folder this backup excludes, or that carries the label `docknest.shared-mount=ignore`, is left out of this check: put the label only on a container, such as a Compose management UI that mounts the projects folder, that never changes the app's data during a backup; such a UI can usually also restart the app through the Docker socket, so do not start or edit the app from it while a backup runs. A label that comes from the image rather than the container is ignored); no explicit exclusiveSourcesConfirmed assertion; non-root SSH; graceful exit code other than zero. Explicitly declared `/tmp`, `/run/mysqld` and `/var/run/mysqld` RAM folders are recreated empty with original size/options and permissions. Their contents disappear when the source stops and are not called persistent backup data. Unknown destinations/options remain blocked. External writers cannot be inferred from Docker alone: the administrator must confirm exclusive ownership. Database-specific shutdown proof beyond the configured clean-exit profile requires integration validation. The Linux integration suite (`scripts/integration-shared-mounts.js`) checks the shared-mount rules on real Docker with a management-UI container that mounts the parent `/opt/docker` folder.

Full ZIP exports never store the decrypted backup on the server. **Download ZIP** first runs a check pass: DockNest reads the whole encrypted backup from its storage, authenticates it (AES-256-GCM and the stored ciphertext checksum), lets the helper validate the package layout while discarding the plaintext, and keeps only the small manifest in memory with the storage object's size, modification time and ETag or version. The browser shows progress, an estimated time left and then "ready for 60 minutes". The download is a second, streamed pass: the ciphertext is read again, decrypted and unpacked as a stream, and the ZIP is written straight to the response, so the first bytes arrive immediately (this keeps proxies such as Cloudflare from cutting the request). Because the ZIP has two kinds of copies and a ZIP can only write one entry at a time, the backup is decrypted twice during a download: the first read writes `recovery-originals/`, the second the browsable `site-files/` and `configuration/` copies.

Integrity guarantee: the backup is verified in full before the download starts, and re-verified while it streams. Before streaming, the storage size, time and ETag or version must still match what was checked, and the manifest streamed again must be byte-identical; otherwise the download is refused with a plain message. While streaming, DockNest recomputes the checksum and checks the GCM tag of both reads, and the response is only finished after both succeed. If the backup is modified between the two passes in a way the metadata does not show, plaintext may already have reached the browser when the mismatch is found: DockNest then destroys the connection so the browser reports a failed download, never a silently complete one, and records `backup.zip_download_failed` in the audit log.

The directory layout is validated as it streams (allowed names, safe paths, a complete manifest, mount paths from the manifest); the first problem ends the stream. Hard links cannot be re-read from a stream: a hard link inside a mount archive becomes a small `.docknest-link.txt` note next to the file it points to, and a shared mount that is a hard link to another mount's archive becomes a `DOCKNEST-SHARED-MOUNT.txt` note plus a note in `recovery-originals/`; the exact bytes remain in the original tar archives. Symlinks are described without creating links, as before. One check or download pass runs at a time per API instance, with the usual download lease protecting the backup from retention. A prepared ZIP is held in memory only, expires after 60 minutes or right after a complete download (an interrupted download keeps it so it can be retried), and is forgotten on restart; leftover `private-exports/` directories from older versions are removed at startup. Interface: `POST /api/backups/:id/zip-exports` (202), `GET /api/backups/:id/zip-exports/:exportId`, `DELETE` to cancel, and `GET .../download`. `GET /api/backups/:id/download?format=zip` still works for backups up to 500 MB (check and stream in one request). ZIP64 supports large archives. ZIP downloads are decrypted, may be larger, and cannot be resumed with byte ranges. The ordinary encrypted download still supports ranges.

Maintenance HTML distribution over SSH is implemented; proxy maintenance uses an administrator-reviewed Nginx integration template. Distribution does not report readiness automatically. A readiness marker alone does not prove routing: public 503 and internal health probes are required. Configure TLS and JSON API responses independently. The public probe requires HTTP 503 with the deployed dbm-maintenance-v1 marker. After internal health succeeds, disabling maintenance also requires a public HTTP 200 response without that marker; failure reinstates maintenance.

Retention removes only ordinary verified backups beyond the configured count after a new successful capture, and respects active download and restore records. Pinned backups are additional to the count. Interrupted jobs enter recovery_required and prevent further work on their server. Resolve source health and watchdog state before changing job status. A single expiring SQLite worker lease (not a lock file) prevents concurrent workers; after an unclean death the next worker takes it over once it is 60 seconds stale and marks interrupted jobs recovery_required. Central restart does not silently assume remote recovery succeeded.

## Run definition (containers started without Compose, 2.16.5)

A backup of a site whose containers were not started by Docker Compose also holds `run-definition/compose.yaml` and
one `run-definition/<container>.env` per container that has environment variables. The Compose file recreates each
container as `docker inspect` showed it (remote/helper/runspec.py): the image is its snapshot image from `images.tar`
(writable layer kept) with the label `docknest.original-image=<original reference>`, and comment lines at the top name
any setting it cannot recreate. Every key and value is a JSON-quoted string (valid YAML, no YAML library). The env
files hold the environment values, single-quoted; a value with a quote or a line break is left out by name (the
snapshot image keeps it). They contain secrets like the manifest, and live only inside the encrypted package.

The files are optional package content, recorded in `manifest.runDefinition` (path to `bytes` and `sha256`) rather than
in `manifest.artifacts`. Restore verifies them when the record is present and refuses a package whose
`run-definition/` folder holds a file the record does not list. Packages without the record, and every older package,
restore exactly as before. Older releases restore these packages (they ignore the folder) but cannot ZIP-export them:
their export refuses the unknown entries. ZIP export keeps the files in `recovery-originals/`. Values are written as
JSON strings with `$` doubled, so Compose never reads part of a value (a path, a log option) as a variable.

## Backup format v2 (incremental backups, 2.12)

An app with incremental backups turned on makes format 2 packages. The envelope is unchanged: the same DBM1 header,
AES-256-GCM, tag and master key. The plaintext is the same gzip tar with `manifest.json`, `images.tar`, `config-*.tar`
and `mount-I-J.tar`, plus one `snapshot-<key>.snar` file per incremental mount (GNU tar's change record, kept so a chain
does not depend on the source server's disk). A package without incremental backups stays format 1.

The manifest gains `formatVersion: 2`, `backupKind` (`full` or `incremental`), `chain` (`id`, `position`,
`parentBackupId`, `parentSha256`) and, per mount, `incremental` (`snapshotKey`, `level`, `snapshotSha256`).
`chainImages` lists original images that are not saved again because an earlier package of the chain holds them.
Committed snapshot images are saved in every package. A full backup that starts a chain has position 0 and no parent.

- Mount archives of a full backup are level 0. Those of an increment are made with `tar --listed-incremental` and hold
  only changed files and directory-listing entries (GNU dumpdirs), which let a restore remove deleted files and apply
  renames. Archives use the POSIX (pax) header format.
- Manifest, config files and the restore guide are always complete. Protected mounts are never incremental.
- A chain is valid only when positions run 0 to n-1 in one chain id, the first package is full, and each package names
  its parent's backup id and the SHA-256 of the parent's encrypted file.
- Restore authenticates every package and checks every link before extracting anything, then extracts the full backup
  and each increment in order with `tar --listed-incremental=/dev/null -x` into one fresh folder per mount. Path
  checks apply to every archive and to every dumpdir entry.
- 2.11 and older refuse format 2 with "Unsupported or incomplete backup". ZIP export works for full backups only.

See [incremental backups](incremental-backups.md) for the design and [independent recovery](independent-recovery.md)
for restoring a chain by hand.
