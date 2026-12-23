# Validation status and release gate

Automated checks cover only the behavior asserted by their test suite. Docker/SSH/Linux integration and a real recovery remain required. No real backup or restore has been proven merely by compiling this project. Record the date, software versions, fixture, observed result, and evidence for each check below.

## Real Linux integration checklist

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

## Real-app validation — 2026-10-30 (2.13.0)

On the owner's three-server installation, with private names and addresses withheld:

- Upgrade 2.12.2 to 2.13.0 with the command-line upgrade, and an earlier in-app Update Center update by the owner.
- Review recovery unlocked an app whose failed backup had locked it; the automatic recovery had finished without clearing maintenance.
- Automatic maintenance page setup on host nginx: one include added to the serving HTTPS block, the redirect block left alone, `nginx -t` passed, the page answered during the test and the app answered normally afterwards.
- A Docker backup with the maintenance page shown completed and verified.
- Incremental chain on a one-container app: a full backup (about 525 MB) and two increments (about 85 MB each), all verified; re-verifying the chain passed.
- Isolated restore tests on a separate test server: a one-container app from a full backup (127 s), the same app from the second increment through its whole chain (151 s), and a two-container app (328 s). Each cleaned up after itself.
- Readiness passed on four apps.
- Boot recovery reboot drill on the DockNest host (2.13.2): boot recovery installed for one app, the server rebooted during a backup and was back in 51 s with every container running. The driver stopped at its first check (it required the staging folder to be 0700; 2.13.2 makes it 0711), so the maintenance page stayed on for about 3–4 minutes until it was turned off by hand after a health check. Fixed in 2.13.3; the fixed driver, started on the same server, recovered the app (1 recovered, 2 ignored, watchdog done) and the app answered normally.

## Known release limitations

Controlled replacement of an existing app is blocked until a validated pre-replacement backup and rollback workflow exists. Generic proxy provisioning, external-source adapters, full graceful-shutdown profiles for every database, and deployment-specific operational alerts require further work and validation. Check implemented API/UI behavior against the original spec; do not infer support from this checklist.

## Current verification evidence

On 2026-10-02, `npm run check` passed the production build and 49 Node tests, including the Python helper suite. Coverage includes authentication/session enforcement, API authorization, authenticated encryption/tamper rejection, queue and retention, scoped configuration browsing, static settings, SFTP streams and private ZIP staging cleanup.

Actual isolated Linux integration passed with Docker 29.1.3: three disposable pinned-SSH hosts, password/key SFTP probes, real Docker capture and second-host restore, database records, mounts, writable layers, ownership, hardlinks, temporary RAM folders, bundled images and isolated grouped networks. Corruption, copy failure and watchdog recovery checks passed. Native static discovery, encrypted SFTP capture and second-host file restore also passed while nginx remained online. Evidence is retained in ignored local QA data.

A native static production backup and private restore verified 33 files and a Full ZIP passed CRC checks for all 45 entries. A Docker application backup also completed after its configuration was corrected. These observations are app-specific; private names, addresses, job IDs, archive sizes, operational scripts and restore paths are intentionally excluded from Git. They do not prove every business workflow or production database is recoverable.

Browser fixtures passed responsive Backup capacity at three heights, stable partial pages, resize preservation, app configuration/discovery and original recovery actions. System health checks cover API/worker availability, failed-job attention, hung requests, recovery, both sidebar layouts and reduced motion. Documentation screenshots intercept every API request with mock responses.

Production health and anonymous-access protections were checked after deployment. Some CDN policies reject server-side public probes; static file readiness reports that limitation rather than changing visitor hosting. Required Docker maintenance and consistency checks remain enforced.

The checklist above still requires deployment-specific acceptance. Replacement restores, custom privilege/network adapters, complete independent disaster recovery and operational alerts remain outside validated scope. Build or browser success alone is never a real recovery validation.

## M1–M5 qualification and manager upgrade — 2026-10-03

Release `3e58f0143ea263736f15f6b068793c8ea5d4d609` passed all five qualification jobs: code/build checks, browser checks, repository/full-history privacy checks, real Linux integration and the controlled-beta gate. The Linux report records Docker 28.0.4 on the runner, with three disposable Docker-in-Docker SSH hosts. Native fixtures used PostgreSQL 16.15, MySQL 8.4.11, MariaDB 11.4.13 and Redis 7.4.11; the retained evidence includes exact image IDs and digests.

Real cold capture and isolated data recovery passed for each engine and a mixed-engine app. MySQL/MariaDB fast-shutdown settings recovered to their original values. Actual forced kills rejected consistency and recovered the source. A package created using the historical pre-M1 helper restored without changing original metadata or inventing application-verification evidence. Linux nested/tmpfs refusal, simulated-boot driver recovery, protected-archive deletion rejection, copy-failure recovery and detached watchdog recovery all passed. A fixture journal copied with the runner's UID was correctly refused by the ownership guard; the fixture now explicitly uses root ownership, while the production guard remains unchanged.

The authorized production manager upgrade gracefully stopped admission and drained the old worker, verified a consistent offline recovery snapshot and final encrypted kit, and switched API and worker together. Held verification compared complete authentication/configuration/backup records, validated all four saved app plans and authenticated all seven retained packages. Worker heartbeat, reconciliation, storage durability, public HTTPS, anonymous API rejection and current HTML/scripts/browser/phone icons passed before normal scheduling resumed. The final queue was empty and the deployment hold was released. No production source capture or restore was initiated by these upgrade checks.

An independently retrieved encrypted manager/key kit matched its recorded checksum and restored into a private local directory, with schedules paused and sessions revoked. Separate environment and mounted-credential copies remain protected on the manager; this does not establish a complete host-loss disaster-recovery drill. Two unused superseded candidate images were removed through exact-ID checks; current and rollback images, volumes and source data were preserved.

Real source-host reboot/systemd automation remains experimental until a dedicated host-reboot drill passes (update: a real reboot drill ran on 2026-10-30 and the driver fixed in 2.13.3 recovered the app; see [Real-app validation](#real-app-validation--2026-10-30-2130)). Production package authentication and valid configuration do not prove application recovery for every retained package; the isolated fixtures establish only their recorded scope. Private addresses, names, credentials, recovery paths and raw server output remain excluded from this evidence.
