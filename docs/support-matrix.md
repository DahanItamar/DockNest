# Support matrix

The M1–M5 code is gated by `npm run check`, privacy/history checks, browser checks and versioned real Linux evidence. Feature implementation is not evidence that an arbitrary app works.

Qualification is per release commit. "Qualified at release 3e58f01" means the exact commit `3e58f0143ea263736f15f6b068793c8ea5d4d609` passed real Linux integration with the versions listed below ([qualification record](#m1m5-qualification-2026-10-03)); the image IDs and digests are kept in that run's evidence. A later commit is qualified only after its own Linux integration run and beta gate pass.

| Configuration | Policy / required evidence |
| --- | --- |
| Rootful Linux Docker, Python 3.9+, x86_64; Docker 28+ for grouped copies | Tested Docker version is recorded by each integration run. Other architectures need their own image/capture/restore evidence. |
| Local bind mounts and default local Docker volumes | Actual Linux mount table, root identity, nested mount detection and exclusive-writer declaration required. Integration uses overlay/local filesystems and a separate bind file. |
| ext2/3/4, XFS, Btrfs, ZFS | Classifier permits them; acceptance is limited to configurations with dedicated capture/restore evidence. Classifier recognition alone does not establish support. |
| NFS/NFS4, CIFS, FUSE, unknown filesystems; nested mounts | Never copied. A whole mount on such a filesystem blocks the backup until the user chooses External storage or Temporary data for it; it is then left out and never read, and the rest of the app is backed up. Nested mounts inside a copied folder stay blocked. Parser and mocked mount-table fixtures cover network filesystems, including storage that does not answer. The Linux integration suite (`scripts/integration-mount-choices.js`) covers a real tmpfs mount, a real NFS share (`nfs4`) and a real SMB share (`cifs`), both mounted by the Linux kernel. This scenario passed in a manual run on GitHub on 2026-12-25 (run 51693211227), with an earlier state of this change. The run itself is marked failed, because a later step that collects the evidence looked in the wrong folder; that step was fixed afterwards. Each release needs its own run. For each of the two shares it showed: the share is listed without a choice and the backup is refused; as External storage the backup completes with no file of the share in the package; when the share stops answering, the backup fails while the app still runs and answers, the readiness check says so, and the next backup completes when the share is back; a restore plan is blocked while the share does not answer; an isolated restore attaches the share read-only and reads it. Other NFS and SMB versions, NAS products, share logins such as Kerberos, and FUSE were not tested on real storage. The suite fails when a kernel module it needs is missing. When storage stops answering after the check and while the app is stopped, the app can only start again once the storage is back. No network filesystem adapter is advertised. |
| Docker volumes with driver options (for example the local driver mounting NFS) | Blocked, and cannot be left out: the options can hold addresses and passwords, and a restore would make an empty plain volume in their place. Mount the share on the host and use a bind mount. |
| PostgreSQL 16, MySQL 8.4, MariaDB 11.4 official images | Qualified at release 3e58f01 (Linux integration) with PostgreSQL 16.15, MySQL 8.4.11 and MariaDB 11.4.13: native clean shutdown and real isolated data recovery passed, including a mixed-engine app. Other major versions, non-official images and external tablespaces remain unsupported. Each new release needs its own run recording the installed version, image ID/digest, clean-shutdown evidence and isolated recovery. |
| Redis 7.4 official image, standalone primary with mounted persistence | Qualified at release 3e58f01 (Linux integration) with Redis 7.4.11: current-stop persistence proof, native offline checks, real isolated key recovery and forced-kill refusal passed. Other versions, cluster, replicas, ACL, TLS and modules remain unsupported and block capture. Each new release needs its own run. |
| MongoDB 6.0, 7.0, 8.0 official images, standalone server | Added in 3.0.0. The CI MongoDB matrix runs Linux integration for each of 6.0, 7.0 and 8.0 with root authentication: clean-stop proof (`WiredTiger closed`, exit code 0, empty `mongod.lock`), isolated restore and a restore test with matching document counts, real SIGKILL refusal, `_FILE` credentials, and refusal of authentication without credentials and of a container without `mongosh`. The release gate needs a passed record for each major. Every replica set member (even a single-member set), sharded clusters, TLS-only mode and other storage engines block capture. Each new release needs its own run. |
| Mixed selected engines | Same writer boundary and ordering; dedicated isolated fixture validates each engine's configured checks. |
| Generic application / SQLite fixture | Explicit declared clean shutdown plus zero exit; actual integration verifies fixture database records/files. No universal database consistency contract. |
| Online dumps (3.0.0, opt-in) of PostgreSQL 16, MySQL 8.4, MariaDB 11.4 official images | Linux integration (`scripts/integration-online-dumps.js`): the database keeps running, the isolated restore and an automatic restore test load the dump and pass the data checks; a non-InnoDB table falls back to the stopped copy. The `online-dumps` scenario is part of the required Linux integration run on every release commit. See [online dumps](online-dumps.md). |
| Other stateful images, stopped native databases, external PostgreSQL tablespaces, unsupported credentials/tool layouts | Blocked or require reviewed adapters. External dependencies cannot be inferred universally from Docker labels. |
| Static nginx roots | Discovered native static root, stable captured/extracted tree; live hosting remains unchanged. Application/CDN behavior needs independent review. |
| Restore | Fresh owned paths, original exact images, no published ports, none/internal isolated networks; no replacement, production cutover or arbitrary mappings. |
| Source boot recovery | Opt-in systemd helper. CI tests its Linux driver with simulated boot identity change. A real server reboot drill on 2026-10-30 found two bugs, both fixed in 2.13.2 and 2.13.3; the fixed driver then recovered the app on that server. Use `--require-host-reboot` to enforce that gate. |
| Independent state/key recovery | Authenticated kit using a consistent SQLite snapshot, independent passphrase and clean target; matching release/environment credentials must be kept separately. |
| Independent protected copy | Root-controlled archive on a separate Linux host with no manager deletion credential; manager-uid deletion refusal is tested. Not a WORM guarantee. |

## Deployment and upgrade gate

1. Pass all CI jobs for the exact commit and retrieve sanitized evidence. Aggregate successful Node/privacy/browser results with the matching Linux report. Run `node scripts/beta-gate.js EVIDENCE.json COMMIT` and, when enabling supported boot automation, `--require-host-reboot` with real reboot evidence.
2. On a manager already running the hold-aware release, run `node scripts/deployment-preflight.js hold`. It checks the queue, unresolved recovery and pending publication/retention operations atomically and blocks new enqueues/scheduler work. A failed check changes nothing. For the first upgrade from an older release, stop both old API and worker gracefully before the final queue check: older code cannot honor this new hold. Recheck after both processes have stopped.
3. Create and verify an encrypted recovery kit, and retain the exact prior application image plus independent mounted credentials. Never copy a live SQLite file without its WAL/online backup protocol.
4. Build and start the new API/worker against the preserved state only after both old processes are stopped. Additive migrations must preserve administrator/password/factors and existing recovery history; CI includes old-schema migration fixtures and repeated startup.
5. Validate health, anonymous API rejection, worker heartbeat, existing app plan/readiness blockers and storage reachability. Run an isolated fixture restore with configured data checks. New safety blockers require explicit configuration review; do not weaken them to make an old app appear ready.
6. Run `node scripts/deployment-preflight.js release` only after verification. Keep rollback state/image until acceptance. Do not restore an old manager snapshot over new jobs or remove in-use Docker images/volumes.

Native engines are qualified only for the versions and release commit above. Until a new release passes its own engine fixtures, treat it as unqualified for those engines. A beta gate must fail on missing, stale, mismatched or failed evidence; screenshots and container health do not substitute for data recovery.

The Node 24 runtime uses `--no-addons` so SSH2 uses standard Node crypto instead of its optional native crypto addon. A Linux qualification run exposed a native addon cleanup crash; disabling optional external addons retains SSH encryption and pinned host-key verification. Direct Node invocations outside the provided npm/Docker entry points must use the same flag.

## Sanitized support intake

Include commit, Node/Python/Docker versions, engine/version and immutable image digest, filesystem types, plan blocker category, anonymized topology and verification dimensions. Use synthetic names/addresses. Exclude environment dumps, Compose secrets, credentials, decrypted manifests, private keys, production domains, full database output and archive contents. Reproduce issues in disposable fixture hosts before advertising a newly supported configuration.

## Known limitations

- Replacing an existing app in place is blocked until there is a validated safety backup and rollback path.
- Not every database or application has a clean-shutdown profile; see the table above.
- A build or browser test is never proof of a real recovery. Replacement restores, custom privilege or network adapters and a complete host-loss disaster-recovery drill are outside the validated scope.

## Real-app results

### 2.13.0, 2026-10-30, the owner's three-server installation

- Upgrade from 2.12.2 with the command-line upgrade, and an earlier in-app Update Center update.
- Review recovery unlocked an app that a failed backup had locked.
- Automatic maintenance page setup on host nginx: `nginx -t` passed, the page answered during the test and the app answered normally afterwards.
- A Docker backup with the maintenance page shown completed and verified.
- Incremental chain on a one-container app: a full backup (about 525 MB) and two increments (about 85 MB each), all verified, and the chain verified again.
- Isolated restore tests on a separate test server: a one-container app from a full backup (127 s), from the second increment through its chain (151 s), and a two-container app (328 s). Each cleaned up after itself.
- Readiness passed on four apps.
- Reboot drill on the DockNest host (2.13.2): the server rebooted during a backup and was back in 51 s with every container running, but the recovery driver stopped on a folder mode check and the maintenance page stayed on until turned off by hand. Fixed in 2.13.3; the fixed driver then recovered the app on the same server.

### Earlier production checks

A native static backup with private restore (33 files, and a full ZIP that passed CRC checks) and one Docker application backup completed. These are specific to those apps and do not show that other apps or databases are recoverable.

## M1–M5 qualification, 2026-10-03

Release `3e58f0143ea263736f15f6b068793c8ea5d4d609` passed code and build checks, browser checks, repository and history privacy checks, real Linux integration (Docker 28.0.4, three disposable Docker-in-Docker SSH hosts) and the beta gate.

- Real cold capture and isolated data recovery passed for each engine and a mixed-engine app. MySQL and MariaDB fast-shutdown settings returned to their original values. Forced kills were refused and the source recovered.
- A package made with the older pre-M1 helper restored without changing its metadata.
- Nested and tmpfs mount refusal, the boot driver with a simulated reboot, protected-archive deletion refusal, copy-failure recovery and watchdog recovery passed.
- A production manager upgrade to that release verified configuration records, four saved app plans and seven retained packages. An independently retrieved recovery kit restored into a private folder. This does not prove every retained package recovers its app, and no production capture or restore was started by those checks.

## Live checks for 3.0.0

What automated tests cannot prove, checked on real systems with fake data only. A real backup or restore still counts as validated only through the Linux Docker run in [release validation](release-validation.md).

### Passed

| Check | Where and notes |
| --- | --- |
| TrueNAS SCALE 25.10 lab: connect with a passwordless-sudo user, discover apps, back up, restore into a new copy, restore test | Lab VM, 2026-11-24, after a fix for staged file transfer under sudo. The restore test measured 20 s. |
| A NAS user without passwordless sudo gets the one-line fix | TrueNAS lab, 2026-11-24. |
| TrueNAS SCALE 24.04 refused with the Kubernetes message | Lab, 2026-11-24. |
| Local folder destination: connect with the same-disk warning, backup, verification, restore | A folder on the test PC, not a USB disk or NAS folder. |
| WebDAV and SMB through the pinned rclone | Adapter level on GitHub runners (store, read back, matching data; WebDAV also refuses a wrong password). Not a full connect in the dashboard against a real Nextcloud or NAS. |
| Rootless Podman: discover, backup, restore copy, restore test, cleanup; a server with Podman and no Docker | GitHub runner. |
| Rootless Docker: discover, backup, restore copy, restore test, second user | Fedora 45 lab VM with SELinux enforcing. It did not run on the GitHub runner, where the rootless installer does not complete. |
| Rootless without memory and CPU delegation is refused; user ID translation into a second user, with an unmappable owner refused; leftover restore folder listed and removed; quadlet, native database engine and split Compose project refused; 2.16.4 refuses a format 3 backup; move preflight blocks low ports and warns when linger is off | GitHub runner. |
| SMTP: test email, client report email with the PDF, retries then one alert on a wrong password | A test mail account, 2026-11-24. Retries were driven by the attempt clock. |
| Client report PDF with Hebrew names (329 KB, 3 apps), no private details in its text | Page 1 rendered to PNG; fake data. |
| Recovery time flags `mayBeLow` and `stale` | Fake database rows. |

### Still untested

- [ ] Google Drive, OneDrive (personal and work or school) and Dropbox with real accounts: connect, back up, restore, revoke access, Needs sign-in, one alert, Reconnect; the OneDrive drive choice.
- [ ] Token paste and your own app ID with real `rclone authorize` output.
- [ ] A real provider rate limit ends the step with the plain message and recovers at the next run.
- [ ] A full WebDAV (Nextcloud) and SMB connect, backup and restore in the dashboard.
- [ ] Local folder on a USB disk and on a NAS folder.
- [ ] On the released image: the pinned rclone checksum and the cloud drive notice on other CPU architectures.
- [ ] The helper runtime image loaded over SSH on a real NAS without Python (the Linux integration suite loads it onto a nested host).
- [ ] Unraid (early access): connect, key kept after reboot, template apps, backup and restore; Compose Manager stacks are not half backed up.
- [ ] Synology DSM (early access): not run on hardware, including the plain info line when connected as a Linux server.
- [ ] Moving an app between container engines: live, only the "not available yet" block was seen; the cross-engine rule is unit-tested only.
- [ ] A stopped image copy step ending the container engine (unit tests only).
- [ ] Recovery time flags after real backups grow.
- [ ] The report PDF in other common viewers, and the day-1 schedule timing in real time.

Open follow-up from the lab run: the readiness list shows "Enable maintenance protection before backing up a live site" in red for an app with maintenance switched off, although the backup runs.

## Acceptance checklist per deployment

Automated checks cover only what their tests assert. Record the date, versions, fixture, observed result and evidence for each item on your own systems. These boxes are a template and none is marked as passed here.

- [ ] Build and start Compose; restart API and worker; verify shared SQLite persistence and secret permissions.
- [ ] Complete first-admin token setup, authenticator enrollment, password+TOTP login, recovery-code use, session expiry, and setup lockout.
- [ ] Verify HTTPS, secure cookies, origin protection, authenticated downloads, and rate limiting.
- [ ] Connect two Linux SSH servers; verify Docker, Python, architecture, disk capacity, and independently pinned host keys. Changed host keys must fail closed.
- [ ] Capture apps with a database, uploaded files, named volumes, bind mounts, writable layers, image IDs, Compose/env files, and ownership/symlinks.
- [ ] Verify all included containers and other writers are identified; unsupported mounts or unresolved dependencies block a complete backup.
- [ ] Backup app A while app B remains active; measure container downtime and public maintenance downtime separately.
- [ ] Verify graceful database shutdown; forced/timeout shutdown must not be called consistent.
- [ ] Verify the app restarts and passes direct health checks before compression/transfer; edits to live data do not modify the staging copy.
- [ ] Interrupt SSH and stop/restart the central manager during shutdown/copy. Verify the local watchdog restarts the app, verifies health, and clears maintenance safely.
- [ ] Fill staging/central disks and interrupt transfer. Verify no incomplete backup is published and earlier good backups survive.
- [ ] Perform eight successful backups with retention seven, plus pinned backups. Verify retention excludes pinned and actively downloaded/restored packages.
- [ ] Verify daily scheduling across timezone/daylight-saving boundaries, disabled policies, restart catch-up behavior, and non-overlap per app/server.
- [ ] Download a large package with HTTP range/resume, authenticate it offline, and detect intentional ciphertext corruption.
- [ ] Restore to a clean compatible host without registry access. Verify images, DB rows, assets, UID/GID, modes, settings, and key application actions.
- [ ] Verify restored copies use distinct names/ports and cannot send real emails, payments, or other outbound actions by default.
- [ ] Verify maintenance 503/Retry-After/no-store responses on the original HTTPS domain and API JSON 503 responses; another app remains unaffected.
- [ ] Turn maintenance on by hand, then run a full backup, an interrupted backup and a Safe Edit. Verify the page stays up each time and goes only when you turn it off or its time limit ends with a healthy app.
- [ ] Verify maintenance is available with the central manager offline, polling reloads the original GET page after health recovery, and POST actions are never replayed.
- [ ] Recover the central manager from independent state/backups/key copies; decrypt and restore without the original manager.
- [ ] Review sanitized audit/job logs and verify no secrets are leaked.
